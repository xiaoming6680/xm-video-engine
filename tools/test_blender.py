"""tools/blender/ 的测试。

  python -m unittest tools/test_blender.py                       # 读镜头表、排帧、续渲这些：普通 Python 就能跑
  BLENDER=<blender 的路径> python -m unittest tools/test_blender.py   # 再加实渲核对（blender 在 PATH 里就不用写）

实渲用处理器、96×54、16 采样，一次几秒，不占显卡也不占渲染锁；没有 Blender 时这部分标成跳过。
"""
import argparse
import contextlib
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

TOOLS = Path(__file__).resolve().parent
sys.path[:0] = [str(TOOLS), str(TOOLS / "blender")]
import cam_project  # noqa: E402
import gpu_lock  # noqa: E402
import lib  # noqa: E402
from lib import plan  # noqa: E402

BLENDER = os.environ.get("BLENDER") or shutil.which("blender")


def args(*argv):
    return plan.parser("").parse_args(argv)


def raw(**kw):
    return {"t0": 1.0, "t1": 1.1, "build": lambda S: S, "at": lambda S, t: {}, **kw}


class ReadShot(unittest.TestCase):
    def test_defaults_and_overrides(self):
        s = plan.read_shot("a", raw(id="别的名字", render={"samples": 64, "shutter": 0.8}), args())
        self.assertEqual((s["id"], s["fps"], s["res"], s["groups"]), ("a", 60, (1920, 1080), None))
        self.assertEqual((s["render"]["samples"], s["render"]["shutter"], s["render"]["mblur"], s["render"]["dof"]), (64, 0.8, True, True))
        s = plan.read_shot("a", raw(render={"samples": 64, "mblur": False}), args("--samples", "8", "--no-dof", "--linear", "--transparent", "--view", "AgX", "--exposure", "-1.5"))
        r = s["render"]
        self.assertEqual((r["samples"], r["dof"], r["linear"], r["transparent"], r["view"], r["exposure"], r["mblur"]), (8, False, True, True, "AgX", -1.5, False))

    def test_shutter_switches_motion_blur(self):
        self.assertFalse(plan.read_shot("a", raw(), args("--shutter", "0"))["render"]["mblur"])
        self.assertTrue(plan.read_shot("a", raw(render={"mblur": False}), args("--shutter", "1.5"))["render"]["mblur"])
        self.assertFalse(plan.read_shot("a", raw(render={"shutter": 0}), args())["render"]["mblur"])

    def test_mistakes_are_named(self):
        for bad, word in (({"t1": 0.5}, "t1"), ({"fps": 23.976}, "fps"), ({"res": (0, 5)}, "res"), ({"render": {"sample": 3}}, "sample"),
                          ({"render": {"shutter": -1}}, "shutter"), ({"render": {"motion_steps": 9}}, "motion_steps")):
            with self.assertRaisesRegex(SystemExit, word):
                plan.read_shot("a", raw(**bad), args())
        with self.assertRaisesRegex(SystemExit, "build"):
            plan.read_shot("a", {"t0": 0, "t1": 1, "at": None}, args())


class CommandLine(unittest.TestCase):
    def test_the_shots_modules_own_switches_pass(self):
        """--static-<名字> 是镜头表自己从 sys.argv 读的开关：提一句就放过，别的参数照常生效；写错的照样报错。"""
        with contextlib.redirect_stdout(io.StringIO()) as out:
            a = plan.parse("", ["--shots", "x", "--samples", "4", "--static-walker", "--static-dog", "--out", "o"])
        self.assertEqual((a.shots, a.samples, a.out), ("x", 4, "o"))
        self.assertIn("--static-walker --static-dog", out.getvalue())
        for bad in (["--sample", "4"], ["--static-a", "--fromm", "3"], ["--static"]):
            with self.assertRaises(SystemExit), contextlib.redirect_stderr(io.StringIO()) as err:
                plan.parse("", bad)
            self.assertIn("不认识的参数", err.getvalue())


class Frames(unittest.TestCase):
    def test_range(self):
        s = plan.read_shot("a", raw(), args())
        self.assertEqual(plan.frame_list(s, args()), [60, 61, 62, 63, 64, 65, 66])
        self.assertEqual(plan.frame_list(s, args("--every", "3")), [60, 63, 66])
        self.assertEqual(plan.frame_list(s, args("--from", "1.05", "--to", "9")), [63, 64, 65, 66])
        self.assertEqual(plan.frame_list(s, args("--still", "1.0,2.5")), [60, 150])
        with self.assertRaisesRegex(SystemExit, "没有要渲的帧"):
            plan.frame_list(s, args("--from", "5"))
        with self.assertRaises(argparse.ArgumentTypeError):
            plan.times("3.2;4")

    def test_key_times_are_centred_on_the_frame(self):
        self.assertEqual(plan.key_times([10, 11], 0.5), [9.0, 9.75, 10.0, 10.25, 10.75, 11.0, 11.25, 12.0])
        self.assertEqual(plan.key_times([10], 0.0), [9.0, 10.0, 11.0])
        self.assertEqual(plan.key_times([10], 3.0, 2), [8.5, 9.0, 9.25, 10.0, 10.75, 11.0, 11.5])  # 步数 2：快门内 5 处


class FilesOnDisk(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="帧!")
        self.addCleanup(self.tmp.cleanup)
        self.dir = self.tmp.name
        self.shot = plan.read_shot("hall", raw(res=(200, 100), groups={"a": [], "b": []}), args())

    def touch(self, *parts):
        p = Path(self.dir, *parts)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(b"x")

    def test_a_frame_is_done_when_every_group_is_there(self):
        f = plan.Files(self.dir, ["exr"], ["a", "b"], whole=False)
        self.touch("a", "0060.exr")
        self.assertFalse(f.done(60))
        self.touch("b", "0060.exr")
        self.assertTrue(f.done(60))
        f.whole = True
        self.assertFalse(f.done(60))
        self.assertEqual(Path(plan.Files(self.dir, ["png"], ["a"], still="hall_x").path(90, "png", "a")).name, "hall_x_1.500_a.png")
        self.assertTrue(os.path.isabs(plan.Files("预览", ["png"]).folder))  # 灯光组由 Blender 自己写文件，相对路径会写到盘符根目录

    def test_manifest_lists_frames_every_group_has(self):
        f = plan.Files(self.dir, ["exr"], ["a", "b"], whole=False)
        for n in (60, 61, 63):
            self.touch("a", f"{n:04d}.exr")
        for n in (60, 63, 64):
            self.touch("b", f"{n:04d}.exr")
        plan.write_manifest(f, self.shot, 50)
        m = json.loads(Path(self.dir, "frames.json").read_text(encoding="utf-8"))
        self.assertEqual((m["res"], m["linear"], m["formats"]), ([100, 50], False, {}))
        self.assertEqual(m["groups"], {"names": ["a", "b"], "formats": {"exr": {"first": 60, "last": 63, "count": 2, "missing": [61, 62]}}})

    def test_changed_settings_are_noticed(self):
        f = plan.Files(self.dir, ["exr"], ["a"], whole=False)
        self.assertEqual(plan.changed_settings(f, self.shot), [])
        plan.write_manifest(f, self.shot, 100)
        self.assertEqual(plan.changed_settings(f, self.shot), [])
        other = plan.read_shot("hall", raw(groups={"a": []}, render={"samples": 9}), args("--exposure", "1"))
        self.assertEqual(plan.changed_settings(f, other), ["exposure 0.0 → 1.0", "samples None → 9"])


class Ease(unittest.TestCase):
    def test_keys(self):
        self.assertEqual(lib.keys(0.5, [(0, (0, 10)), (1, (2, 20))]), (1.0, 15.0))
        self.assertEqual(lib.keys(9, [(0, 1.0), (1, 3.0)]), 3.0)

    def test_frame_of_matches_the_engine(self):
        self.assertEqual([lib.frame_of(t) for t in (0.0, 1 / 120 - 1e-6, 1 / 120, 1.0)], [0, 0, 1, 60])


# ------------------------------------------------------------------ 实渲

SHOTS = '''
import math
import lib
from mathutils import Vector

LOW = dict(samples=16, threshold=0.0, min_samples=0, denoise=False)


def room(S):
    lib.plane('floor', 6, 6, mat=lib.principled('f', '#B0B0B0', 0.5))
    lib.box('cube', (0.8, 0.8, 0.8), (0, 0, 0.5), lib.principled('c', '#D05030', 0.3, metal=0.4), bev=0.05)
    lib.area('key', (-3, -3, 4), (0, 0, 0.4), 1.5, 300, '#FFB070')
    lib.area('lamp_a', (3, -2, 3), (0, 0, 0.4), 0.8, 150, '#60A0FF')
    lib.area('lamp_b', (3, 2, 3), (0, 0, 0.4), 0.8, 150, '#60FFA0')
    lib.box('sign', (0.3, 0.05, 0.3), (1.0, 0.2, 0.6), lib.emission_mat('em', '#FF2040', 4.0))
    lib.world_color('#202838', 0.6)


def orbit(S, t):
    a = t * 2.0
    return {'cam': dict(eye=(4 * math.sin(a), -4 * math.cos(a), 2.0), target=(0, 0, 0.4), lens=40, fstop=1.2), 'objs': {'cube': {'rot': (0, 0, t * 6)}}}


def slab(S):
    """一块斜着的发光平板：边上的像素只盖住一部分。"""
    lib.plane('p', 2.2, 1.0, mat=lib.emission_mat('e', '#E0A060', 1.6), rot=(math.pi / 2, 0.12, 0))


def pane(S):
    """一块很光的玻璃板，正对镜头映出一盏灯：高光很亮，玻璃本身几乎全透。"""
    lib.plane('glass', 1.6, 1.6, mat=lib.principled('g', '#FFFFFF', 0.08, trans=1.0, ior=1.5), rot=(math.pi / 2, 0, 0))
    lib.area('lamp', (0, -6, 0.6), (0, 0, 0), 0.5, 400)


def ball(S):
    """一个发光的小方块匀速往右，每帧走 1/60 × 24 = 0.4 米。"""
    lib.box('b', (0.2, 0.2, 0.2), mat=lib.emission_mat('e', '#FFFFFF', 1.0))


def front(S, t):
    return {'cam': dict(eye=(0, -6, 0), target=(0, 0, 0), lens=50, fstop=64)}


def near(S, t):
    """对焦在平板前面 4 米：开了景深，平板的边就虚。"""
    return {'cam': dict(eye=(0, -6, 0), target=(0, 0, 0), lens=50, fstop=0.2, focus=2.0)}


def dot(S):
    """离镜头 6 米的一个小亮点，对焦在 2 米。"""
    lib.instance('dot', lib.sphere_mesh('dot', 0.06, 16, 8, lib.emission_mat('e', '#FFFFFF', 100.0)))
    S['cam'].data.dof.aperture_blades = 0  # 圆光圈（默认七片，虚化是七边形，面积小一成多）


def soft(S, t):
    return {'cam': dict(eye=(0, -6, 0), target=(0, 0, 0), lens=50, fstop=lib.fstop_for(0.25, 50, 2.0, 6.0), focus=2.0)}


def slide(S, t):
    return {**front(S, t), 'objs': {'b': {'loc': ((t - 0.05) * 24, 0, 0)}}}


EYE = (0, -6, 0)


def lamp_at(S, p, d):
    """小灯放在 p 点反弹出去的方向 d 上。"""
    lib.area('lamp', p + d * 6, p, 0.3, 400)
    S['spot'] = tuple(p)
    return S


def shiny_ball(S):
    n = Vector((-0.35, -0.8, 0.45)).normalized()
    lib.instance('ball', lib.sphere_mesh('ball', 1.0, 96, 48, lib.chrome(rough=0.12)))
    return lamp_at(S, n, lib.mirror_dir(EYE, n, n))


def shiny_tube(S):
    axis = Vector((0.25, 0.1, 1.0))
    lib.cyl('tube', 0.4, 3.0, mat=lib.chrome(rough=0.12), rot=axis.to_track_quat('Z', 'Y').to_euler())
    n, d = lib.tube_dirs(EYE, (0, 0, 0), axis)[3]
    return lamp_at(S, n * 0.4, d)


def look(S, t):
    return {**front(S, t), 'points': {'spot': S['spot']}}


def follow(S, t):
    """机位从文件里来（tools/blender/camfit.py 的输出）。"""
    return {'cam': {**lib.cam_file('ref_cam.json')(t), 'focus': 5.0}}


def shot(build, at, groups=None, **render):
    return lambda P: dict(t0=0.0, t1=0.05, fps=60, res=(96, 54), build=build, at=at, groups=groups, whole=True, render={**LOW, **render})


G = {'key': ['key'], 'lamps': ['lamp_*'], 'sign': ['sign']}
SHOTS = {
    'lit': shot(room, orbit, G, linear=True),
    'fog': shot(room, orbit, G, linear=True, transparent=True, exposure=0.5, haze=dict(color='#8090C0', start=2, depth=6, amount=0.8)),
    'all': shot(room, orbit, {**G, 'sky': ['world']}, linear=True),
    'typo': shot(room, orbit, {'key': ['kye']}),
    'slide': shot(ball, slide, linear=True, transparent=True),
    'deep': shot(slab, near),
    'follow': shot(slab, follow),
    'bokeh': shot(dot, soft, linear=True, samples=1024),
    'ball': shot(shiny_ball, look, linear=True, samples=64),
    'tube': shot(shiny_tube, look, linear=True, samples=64),
    **{'pane_' + k: shot(pane, front, transparent=True, glass=True, linear=k == 'linear', samples=64) for k in ('linear', 'khronos')},
    **{'edge_' + v.split()[0]: shot(slab, front, view=v, transparent=True, samples=64) for v in ('Khronos PBR Neutral', 'AgX', 'Filmic', 'Standard')},
}
'''

DUMP = """
import sys, numpy as np, OpenImageIO as oiio
out, *files = sys.argv[sys.argv.index('--') + 1:]
got = []
for f in files:
    i = oiio.ImageInput.open(f); s = i.spec()
    got.append(np.asarray(i.read_image(oiio.FLOAT)).reshape(s.height, s.width, s.nchannels)); i.close()
np.savez(out, *got)
"""


@unittest.skipUnless(BLENDER, "没有 Blender：把 BLENDER 设成它的路径，或加进 PATH")
class Render(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory(prefix="片子!")
        cls.addClassCleanup(cls.tmp.cleanup)
        cls.root = Path(cls.tmp.name, "项目")
        for name, text in (("blender/t_shots.py", SHOTS), ("dump.py", DUMP), ("data/audio.json", "{}")):
            p = cls.root / name
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(text, encoding="utf-8")
        cls.env = {**os.environ, "BLENDER_DEVICE": "CPU", "PYTHONUTF8": "1", gpu_lock.ENV_PATH: str(Path(cls.tmp.name, "锁"))}

    def blender(self, script, *argv, ok=True):
        r = subprocess.run([BLENDER, "-b", "--factory-startup", "-P", str(script), "--", *argv], env=self.env, cwd=self.root,
                           capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=300)
        if ok:
            self.assertEqual(r.returncode, 0, (r.stdout + r.stderr)[-3000:])
        return r

    def render(self, shot, *argv, ok=True):
        return self.blender(TOOLS / "blender" / "render.py", "--root", str(self.root), "--shots", "t_shots", "--shot", shot, *argv, ok=ok)

    def read(self, *files):
        """几张 EXR 的像素（高, 宽, 通道），线性值。"""
        self.blender(self.root / "dump.py", str(self.root / "got.npz"), *[str(f) for f in files])
        with np.load(self.root / "got.npz") as z:
            return [z[f"arr_{i}"] for i in range(len(files))]

    def seq(self, shot):
        return self.root / "assets" / "blender" / shot

    def test_edges_keep_their_colour(self):
        """透明底：半透明边缘的颜色 ÷ 透明度，要和不透明的中间一样（0.97–1.03）。修之前 Khronos 是 1.21 / 1.10 / 0.69。"""
        names = ["edge_Khronos", "edge_AgX", "edge_Filmic", "edge_Standard"]
        for n in names:
            self.render(n, "--exr", "--to", "0")
        for n, a in zip(names, self.read(*[self.seq(n) / "0000.exr" for n in names])):
            edge = (a[..., 3] > 0.2) & (a[..., 3] < 0.8)
            self.assertGreater(edge.sum(), 40)
            ratio = (a[edge][:, :3] / a[edge][:, 3:]).mean(0) / a[27, 48, :3]
            self.assertTrue(((ratio > 0.97) & (ratio < 1.03)).all(), f"{n}: {ratio}")

    def test_highlights_on_glass_survive_the_tone_mapping(self):
        """透明底上的玻璃高光：透明度只有百分之几，亮度却有好几倍白。映射之后仍然要是亮的，不能跟着透明度一起没掉。"""
        for n in ("pane_linear", "pane_khronos"):
            self.render(n, "--exr", "--to", "0")
        light, mapped = self.read(self.seq("pane_linear") / "0000.exr", self.seq("pane_khronos") / "0000.exr")
        hot = (light[..., :3].min(2) > 5) & (light[..., 3] < 0.2)
        self.assertGreater(hot.sum(), 5)
        self.assertGreater(mapped[hot][:, :3].min(), 0.85)
        np.testing.assert_allclose(mapped[..., 3], light[..., 3], atol=1e-3)

    def test_groups_add_up_to_the_whole(self):
        """没有降噪时各组相加 = 整图（半浮点的舍入以内），有深度雾、透明底、曝光时也一样；没写进 groups 的灯在 rest 里。"""
        self.assertIn("world", self.render("lit").stdout)
        self.assertIn("GROUPS key lamps sign rest", self.render("lit", "--disable", "lamp_", "--to", "0", "--out", str(self.root / "藏")).stdout)  # 藏掉的灯照样认得，那一组是黑的
        self.render("fog")
        self.render("all", "--to", "0")
        for shot, names in (("lit", ["key", "lamps", "sign", "rest"]), ("fog", ["haze", "key", "lamps", "sign", "rest"]), ("all", ["key", "lamps", "sign", "sky"])):
            d = self.seq(shot)
            m = json.loads((d / "frames.json").read_text(encoding="utf-8"))
            self.assertEqual((m["groups"]["names"], m["linear"]), (names, True))
            f = m["groups"]["formats"]["exr"]["last"]
            whole, *parts = self.read(d / f"{f:04d}.exr", *[d / g / f"{f:04d}.exr" for g in names])
            total = sum(p[..., :3] for p in parts)
            self.assertGreater(whole[..., :3].mean(), 0.1)
            self.assertLess(np.abs(total - whole[..., :3]).max(), 2e-3 * max(1.0, whole.max()))
            for p in parts:
                self.assertGreater(p[..., :3].max(), 0.01)  # 每组都真的有光
                if whole.shape[2] == 4:
                    np.testing.assert_array_equal(p[..., 3], whole[..., 3])
        self.assertFalse(list(d.glob(".part-*")))

    def test_resume_renders_only_what_is_missing(self):
        d = self.root / "续"
        first = self.render("lit", "--out", "续").stdout  # 相对路径按当前目录算（交给 Blender 的话，它当成盘符根目录下的）
        self.assertIn("DONE lit: 4 frames", first)
        same = self.render("lit", "--out", str(d)).stdout
        self.assertIn("DONE lit: 0 frames", same)
        self.assertNotIn("[注意]", same)
        (d / "lamps" / "0002.exr").unlink()
        again = self.render("lit", "--out", str(d), "--samples", "4").stdout
        self.assertIn("FRAME 2 ", again)
        self.assertIn("DONE lit: 1 frames", again)
        self.assertIn("samples 16 → 4", again)  # 换了设置接着渲：提醒
        self.assertNotIn("groups", again.split("[注意]")[1].splitlines()[0])

    def test_motion_blur_is_centred_and_optional(self):
        """快门以这一帧为中心：拖影的重心和不开运动模糊时的位置重合，长度等于快门内走的距离。"""
        for tag, extra in (("on", ["--shutter", "1"]), ("off", ["--shutter", "0"])):
            self.render("slide", "--out", str(self.root / tag), *extra)
        on, off = self.read(self.root / "on" / "0003.exr", self.root / "off" / "0003.exr")
        x = np.arange(96)
        (a, b), (wa, wb) = zip(*[((c := i[..., 3].sum(0)) @ x / c.sum(), (c > 0.02 * c.max()).sum()) for i in (on, off)])
        self.assertAlmostEqual(a, b, delta=0.2)
        self.assertAlmostEqual(wa - wb, 0.4 * 50 / 36 / 6 * 96, delta=2.5)  # 0.4 米在画面上是几个像素
        self.assertAlmostEqual(on[..., 3].sum(), off[..., 3].sum(), delta=0.03 * off[..., 3].sum())

    def test_depth_of_field_and_transparency_are_optional(self):
        for tag, extra in (("solid", []), ("soft", ["--transparent"]), ("sharp", ["--transparent", "--no-dof"])):
            self.render("deep", "--exr", "--to", "0", "--samples", "64", "--out", str(self.root / tag), *extra)
        solid, soft, sharp = self.read(*[self.root / t / "0000.exr" for t in ("solid", "soft", "sharp")])
        self.assertEqual((solid.shape[2], soft.shape[2]), (3, 4))
        self.assertEqual((sharp[0, 0, 3], sharp[27, 48, 3]), (0.0, 1.0))
        half = lambda i: ((i[..., 3] > 0.05) & (i[..., 3] < 0.95)).sum()  # noqa: E731  半透明的像素：虚边越宽越多
        self.assertGreater(half(soft), 5 * half(sharp))

    def test_fstop_gives_the_blur_asked_for(self):
        """fstop_for(0.25, …)：失焦的亮点虚成画面宽四分之一（24 像素）的圆。"""
        self.render("bokeh", "--shutter", "0", "--to", "0")
        im = self.read(self.seq("bokeh") / "0000.exr")[0][..., :3].mean(2)
        disc = im > 0.5 * im[25:29, 46:50].mean()
        self.assertAlmostEqual(2 * np.sqrt(disc.sum() / np.pi), 24, delta=1.5)

    def test_lamps_land_where_the_highlight_should_be(self):
        """灯按 mirror_dir、tube_dirs 放：球上、管子上最亮的地方就是当初指定的那一点。"""
        for name in ("ball", "tube"):
            self.render(name, "--to", "0")
            im = self.read(self.seq(name) / "0000.exr")[0][..., :3].mean(2)
            cam = next(r for r in json.loads((self.seq(name) / "cam.json").read_text(encoding="utf-8"))["frames"] if r["f"] == 0)
            x, y, _ = cam_project.project(cam, [96, 54], cam["points"]["spot"])
            j, i = np.unravel_index(im.argmax(), im.shape)
            self.assertLess(np.hypot(i + 0.5 - x, j + 0.5 - y), 1.5, name)

    def test_camera_from_a_file(self):
        """camfit.py 写的机位原样变成镜头的机位：每帧的位置、朝向、焦距和文件里的一样。"""
        unit = lambda q: (np.array(q) / np.linalg.norm(q)).tolist()  # noqa: E731
        rows = [{"f": k, "p": [k * 0.5, -6.0, 1.0 + k], "q": unit([1, 0.1 * k, 0, 1]), "lens": 30.0 + k} for k in range(4)]
        (self.root / "ref_cam.json").write_text(json.dumps({"fps": 60, "first": 0, "frames": rows}), encoding="utf-8")
        self.render("follow", "--camjson")
        got = {r["f"]: r for r in json.loads((self.seq("follow") / "cam.json").read_text(encoding="utf-8"))["frames"]}
        for r in rows:
            np.testing.assert_allclose(got[r["f"]]["p"], r["p"], atol=1e-4)
            np.testing.assert_allclose(np.abs(np.dot(got[r["f"]]["q"], r["q"])), 1.0, atol=1e-5)
            self.assertAlmostEqual(got[r["f"]]["lens"], r["lens"], places=3)

    def test_mistakes_stop_with_a_message(self):
        r = self.render("typo", ok=False)
        self.assertEqual(r.returncode, 1)
        self.assertRegex(r.stdout + r.stderr, "kye.*找不到.*key")
        r = self.render("nope", ok=False)
        self.assertRegex(r.stdout + r.stderr, "镜头表里没有 nope")

    def test_waits_for_the_render_lock(self):
        lock = self.env[gpu_lock.ENV_PATH]
        with gpu_lock.hold("别人在渲", path=lock):
            r = self.render("slide", "--lock", "--lock-wait", "0.01", "--out", str(self.root / "等"), ok=False)
            self.assertEqual(r.returncode, 1)
            self.assertRegex(r.stdout + r.stderr, "别人在渲")
            self.assertNotIn("Traceback", r.stdout + r.stderr)
            self.assertNotIn("FRAME", r.stdout)
        self.assertIn("DONE slide: 4 frames", self.render("slide", "--lock", "--out", str(self.root / "等")).stdout)
        self.assertFalse(os.path.exists(lock))


if __name__ == "__main__":
    unittest.main()
