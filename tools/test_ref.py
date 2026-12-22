"""tools/ref.py 的测试：两边同刻对齐、裁剪提亮刻度、切点后回稳、调色曲线、并排视频。片子都现做，不需要真片。

  python -m unittest tools/test_ref.py
"""
import json
import os
import subprocess
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

import cv2
import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
import ref as R  # noqa: E402
from test_frames import H, W, Temp, number, numbered  # noqa: E402
from frames import MediaError, ffmpeg, frame_at, frames_at, imwrite, video  # noqa: E402

TOOL = Path(__file__).resolve().parent / "ref.py"


def clip(out: Path, frames: np.ndarray, fps: float = 24) -> Path:
    """RGB 帧 → 几乎无损、带 BT.709 标签的视频。"""
    n, h, w, _ = frames.shape
    ffmpeg("-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{w}x{h}", "-r", str(fps), "-i", "-", "-vf",
           "scale=out_color_matrix=bt709:out_range=tv,format=yuv444p,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709",
           "-c:v", "libx264", "-preset", "veryfast", "-crf", "4", out, stdin=frames.astype(np.uint8).tobytes())
    return out


def pic(path: Path, mode: str = "RGB") -> np.ndarray:
    with Image.open(path) as im:
        return np.asarray(im.convert(mode))


def texture(seed: int, w: int = 320, h: int = 180) -> np.ndarray:
    """有大块有细节的彩色图，0–1，亮度铺满 0.15–0.85。"""
    rng = np.random.default_rng(seed)
    big = cv2.GaussianBlur(rng.random((h, w, 3)).astype(np.float32), (0, 0), 12)
    fine = cv2.GaussianBlur(rng.random((h, w, 1)).astype(np.float32), (0, 0), 1.2)
    x = (big - big.min()) / np.ptp(big) * 0.8 + ((fine - fine.min()) / np.ptp(fine))[..., None] * 0.2
    return 0.15 + 0.7 * (x - x.min()) / np.ptp(x)


class RefTest(Temp):
    def run_tool(self, *args, ok=True):
        r = subprocess.run([sys.executable, str(TOOL), *map(str, args)], cwd=self.d, capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(r.returncode == 0, ok, r.stdout + r.stderr)
        return r.stdout + r.stderr


class PairTest(RefTest):
    def test_24_and_60_fps_show_the_same_moment(self):
        """24 帧的原片和 60 帧的成片：原片第 n 帧出现的那一刻，我们屏幕上是第 floor(t × 60) 帧。两边还各错开一点。"""
        a, b = numbered(self.d / "原片!.mp4", "24"), numbered(self.d / "ours.mp4", "60", 240)
        ns = [30, 31, 32, 33, 47, 60]
        self.run_tool("pair", a, ",".join(map(str, ns)), "--ours", b, "--ref-start", "0.5", "--ours-start", "0.25", "--width", W, "--cols", 1, "--rows", 9, "-o", "p.png")
        im = pic(self.d / "p.png", "L")
        cells = [im[i * (2 * H + 2 + 4):][:2 * H + 2] for i in range(len(ns))]
        self.assertEqual([number(c[:H]) for c in cells], ns)
        song = [n / 24 - 0.5 for n in ns]                                       # 歌曲秒 = 原片秒 − ref-start；我们的视频秒 = 歌曲秒 − ours-start
        self.assertEqual([number(c[H + 2:]) for c in cells], [int((t - 0.25) * 60 + 1e-6) for t in song])

    def test_past_our_end_is_black_not_the_last_frame(self):
        a, b = numbered(self.d / "a.mp4", "24"), numbered(self.d / "b.mp4", "60", 63)            # 我们只有 1.05 秒
        self.run_tool("pair", a, "24,48", "--ours", b, "--width", W, "--cols", 1, "-o", "p.png")
        im = pic(self.d / "p.png", "L")
        self.assertEqual([number(im[i * (2 * H + 6) + H + 2:][:H]) for i in (0, 1)], [60, 0])
        self.assertIn("还要写看哪几帧", self.run_tool("pair", a, "--ours", b, ok=False))

    def test_footage_folders_keep_their_own_numbers(self):
        a = numbered(self.d / "a.mp4", "24")
        subprocess.run([sys.executable, str(TOOL.with_name("footage.py")), str(a), "--out", "clip", "--from", "1"], cwd=self.d, check=True, capture_output=True)
        s = R.Side(self.d / "clip")                                                              # 从原片 1 秒抽起：这一路的第 0 秒是第 24 帧
        self.assertEqual([number(x) for x in s.at([0, 0.5])], [24, 36])

    def test_stills_are_found_by_their_time(self):
        a = numbered(self.d / "a.mp4", "24")
        for n in (3, 12, 30):                                                   # 0.125 秒：JS 的 toFixed 写成 0.13，Python 会写成 0.12
            im = np.zeros((H, W, 3), np.uint8)
            im[:, 4:36] = 235 * (n & 1)
            imwrite(self.d / "stills" / f"f_{int(n / 24 * 100 + 0.5) / 100:07.2f}.png", im)
        self.run_tool("pair", a, "3,12,30", "--ours", "stills", "--ref-start", 0, "--width", W, "--cols", 1, "-o", "p.png")
        im = pic(self.d / "p.png", "L")
        self.assertEqual([number(im[i * (2 * H + 6) + H + 2:][:H]) for i in range(3)], [1, 0, 0])
        self.assertIn("没有 2.000 秒的静帧", self.run_tool("pair", a, "48", "--ours", "stills", ok=False))

    def test_spans(self):
        s = R.Side(numbered(self.d / "a.mp4", "24"))
        a = SimpleNamespace(shots=None)
        for spec, want in (("5", [5]), ("5:8", [5, 6, 7, 8]), ("5:12:3", [5, 8, 11]), ("1.02s", [24]), ("1s:1.1s", [24, 25, 26]), ("3, 0.5s", [3, 12]), ("155:400", list(range(155, 160)))):
            self.assertEqual(R.pick(spec, s, a), want, spec)
        for bad, why in (("1.5", "秒要带 s"), ("a:b", "看不懂"), ("900", "不在片子里")):
            with self.assertRaisesRegex(MediaError, why):
                R.pick(bad, s, a)

    def test_two_pictures_and_no_app(self):
        for n, v in (("a.png", 60), ("b.png", 90)):
            imwrite(self.d / n, np.full((90, 160, 3), v, np.uint8))
        self.run_tool("pair", "a.png", "--ours", "b.png", "--diff", "--side", "--width", 480, "-o", "p.png")
        im = pic(self.d / "p.png", "RGB")
        self.assertEqual([int(im[70, x, 1]) for x in (80, 240, 400)], [60, 90, 60])      # 差 30，画成两倍
        self.assertIn("这里没有 app", self.run_tool("pair", numbered(self.d / "a.mp4"), "3", ok=False))

    def app(self, code=0, draw=True):
        """假装这里有 app：记下 bun 每次收到的参数和时刻，按要的时刻各写一张图。"""
        (self.d / "app/scripts").mkdir(parents=True)
        (self.d / "app/scripts/render.ts").write_text("", encoding="utf-8")
        for obj, name in ((R, "ROOT"), (R, "find_bun"), (R.subprocess, "run")):
            self.addCleanup(setattr, obj, name, getattr(obj, name))
        self.addCleanup(os.chdir, os.getcwd())
        os.chdir(self.d)
        real, calls = subprocess.run, []

        def fake(cmd, **kw):
            if cmd[0] != "bun.exe":
                return real(cmd, **kw)
            times = cmd[cmd.index("--t") + 1] if "--t" in cmd else cmd[2]        # render.ts stills --t 时刻；shot.ts 时刻
            calls.append((cmd[1:], [float(t) for t in times.split(",")]))
            for t in calls[-1][1] if draw else ():
                imwrite(Path(cmd[cmd.index("--out") + 1]) / f"f_{t:07.3f}.png", np.full((H, W, 3), 50, np.uint8))
            return SimpleNamespace(returncode=code, stdout="", stderr="")
        R.ROOT, R.find_bun, R.subprocess.run = self.d, lambda: "bun.exe", fake
        return SimpleNamespace(ours=None, query="swap=a:b", only=None, samples=2, ours_start=None), calls

    def test_app_stills(self):
        """不给 --ours：让 app 出静帧。时刻、两个网址参数都要传到；正好是切点的时刻不能被截到切点之前。"""
        opts, calls = self.app()
        a = R.Side(numbered(self.d / "a.mp4", "24"))
        cut = 5042 / 24                                                          # 210.0833…：写成四位小数会变小
        for script, head in (("render.ts", ["scripts/render.ts", "stills", "--t"]), ("shot.ts", ["scripts/shot.ts"])):        # 有 shot.ts 就用它
            (self.d / "app/scripts" / script).write_text("", encoding="utf-8")
            with R.our_side(opts, a, [0.5, cut], "grade=off") as (s, zero):
                self.assertEqual((zero, [x.shape for x in s.at([0.5, cut])]), (0.0, [(H, W, 3)] * 2))
                tmp = s.path
            self.assertFalse(tmp.exists())
            cmd, times = calls.pop()
            self.assertEqual(cmd[:len(head)], head)
            self.assertTrue(all(0 <= x - t < 1e-3 for x, t in zip(times, (0.5, cut), strict=True)), times)
            self.assertEqual((cmd[cmd.index("--query") + 1], cmd[cmd.index("--samples") + 1]), ("swap=a:b&grade=off", "2"))
        with self.assertRaisesRegex(MediaError, "在开头之前"):
            with R.our_side(opts, a, [-1.0, 0.5]):
                pass

    def test_app_stills_with_a_broken_scene(self):
        """某个场景出错，退出码是 1，图照样有：接着比。"""
        opts, _ = self.app(code=1)
        with R.our_side(opts, R.Side(numbered(self.d / "a.mp4", "24")), [0.5]) as (s, _):
            self.assertEqual(len(s.at([0.5])), 1)

    def test_app_draws_nothing(self):
        opts, _ = self.app(code=1, draw=False)
        with self.assertRaisesRegex(MediaError, "没出成静帧"):
            with R.our_side(opts, R.Side(numbered(self.d / "a.mp4", "24")), [0.5]):
                pass

    def test_no_bun(self):
        """这个 Python 找不到 bun：给出能照抄的下一步。"""
        opts, _ = self.app()
        a = R.Side(numbered(self.d / "a.mp4", "24"))
        R.find_bun = lambda: str(self.d / "没有这个程序")
        with self.assertRaisesRegex(MediaError, r"bash out/ref/stills.sh.*--ungraded"):
            with R.our_side(opts, a, [0.5], "grade=off"):
                pass
        self.assertIn("'swap=a:b&grade=off'", (self.d / "out/ref/stills.sh").read_text(encoding="utf-8"))


class LookTest(RefTest):
    def test_crop_brighten_channel_ruler(self):
        im = np.zeros((200, 400, 3), np.uint8)
        im[:, :, 2] = np.arange(400) // 4                                        # 红通道从左到右 0–99
        im[100:, :, 1] = 40
        imwrite(self.d / "图.png", im)
        self.run_tool("look", "图.png", "--box", "100,50,300,150", "--gain", 2, "--width", 200, "-o", "a.png")
        a = pic(self.d / "a.png")
        self.assertEqual(a.shape[:2], (100, 200))
        self.assertAlmostEqual(int(a[20, 100, 0]), 2 * (200 // 4), delta=2)      # 裁出来的 (100, 20) 是原图的 (200, 70)
        self.assertEqual((int(a[20, 100, 1]), int(a[80, 100, 1])), (0, 80))
        self.run_tool("look", "图.png", "--chan", "g", "--gamma", 0.5, "--width", 400, "-o", "g.png")
        g = pic(self.d / "g.png")
        self.assertTrue((g[150, 200] == round((40 / 255) ** 0.5 * 255)).all() and (g[50, 200] == 0).all())
        self.assertIn("rgb(50, 40, 0)  #322800", self.run_tool("look", "图.png", "--pt", "200,150", "-o", "g.png"))
        self.run_tool("look", "图.png", "--box", "100,0,300,200", "--chan", "b", "--ruler", "--width", 400, "-o", "r.png")
        r = pic(self.d / "r.png", "L").astype(int)    # 200 像素宽：每 20 一条线，放大一倍后每 40 一条
        lines = [x for x in range(2, 398) if r[30:200, x].min() > 20]
        self.assertEqual(lines, list(range(40, 398, 40)))

    def test_pull_names_are_frame_numbers(self):
        a = numbered(self.d / "refs/片.mp4" if (self.d / "refs").mkdir() is None else None, "24")
        self.run_tool("pull", a, "--from", 1, "--to", 2)
        d = self.d / "refs/片/frames"
        self.assertEqual(sorted(p.name for p in d.glob("*.jpg")), [f"{n:05d}.jpg" for n in range(24, 48)])
        self.assertEqual([number(pic(d / f"{n:05d}.jpg", "L")) for n in (24, 47)], [24, 47])
        for src, n in (("refs/片", 30), ("refs/片", 100)):                        # 解过的读图片，没解的那一段从原片取
            self.run_tool("look", src, n, "--width", W, "-o", "one.png")
            self.assertEqual(number(pic(self.d / "one.png", "L")), n)


class ShotsTest(RefTest):
    def test_cut_flash_blur_and_colour(self):
        """第 40 帧切：新镜头亮 1.5 倍用 6 帧落回，糊用 10 帧变清，颜色从 0.4 用 8 帧回满。"""
        A, B, fr = texture(1), texture(2) * 0.6, []
        for _ in range(40):
            fr.append(A)
        for k in range(40):
            x = B if k >= 10 else cv2.GaussianBlur(B, (0, 0), 6 * (1 - k / 10) + 0.01)
            grey = x.mean(axis=2, keepdims=True)
            x = grey + (x - grey) * min(1, 0.4 + 0.6 * k / 8)
            fr.append(np.clip(x * max(1, 1.5 - 0.5 * k / 6), 0, 1))
        clip(self.d / "s.mp4", np.stack(fr) * 255)
        self.run_tool("shots", "s.mp4")
        t = json.loads((self.d / "refs/s/shots.json").read_text(encoding="utf-8"))["shots"]
        self.assertEqual([(s["first"], s["last"], s["how"]) for s in t], [(0, 39, "片头"), (40, 79, "切")])
        m = t[1]["settle"]
        self.assertAlmostEqual(m["luma"]["ratio"], 1.5, delta=0.06)
        self.assertLess(m["sharp"]["ratio"], 0.4)
        self.assertAlmostEqual(m["sat"]["ratio"], 0.4, delta=0.08)
        for k, n in (("luma", 6), ("sharp", 10), ("sat", 8)):
            self.assertAlmostEqual(m[k]["frames"], n, delta=2, msg=k)
        self.assertEqual([t[0]["settle"][k]["frames"] for k in m], [0, 0, 0])
        self.run_tool("pair", "s.mp4", "shots", "--ours", "s.mp4", "--width", 160, "--cols", 2, "-o", "wall.png")     # 每个镜头中间一帧
        self.assertEqual(pic(self.d / "wall.png").shape[:2], (2 * 90 + 2, 2 * 160 + 4))
        side = R.Side(self.d / "s.mp4")
        opts = SimpleNamespace(shots=self.d / "refs/s/shots.json")
        self.assertEqual([R.pick(x, side, opts) for x in ("cuts", "shots", "cuts:1s:2s", "shots:0:5")], [[38, 39, 40, 41], [19, 59], [38, 39, 40, 41], [19]])


class ToneTest(RefTest):
    def test_known_gain_and_offset_come_back(self):
        ours = texture(5).reshape(-1, 3)
        for gain, lift in ((1.0, 0.0), (0.7, 0.08), (1.3, -0.12), (0.55, 0.12), (1.4, -0.2)):
            ref = ours * gain + lift
            c = R.T.fit(ours, ref, 1)
            self.assertTrue((np.diff(c, axis=1) >= 0).all() and c.min() >= 0 and c.max() <= 1)
            for k in range(3):
                xs = np.linspace(*np.percentile(ours[:, k], [1, 99]), 50)
                worst = np.abs(np.interp(xs, R.T.KNOTS, c[k]) - (gain * xs + lift)).max()
                self.assertLess(worst, 0.02, f"增益 {gain} 偏移 {lift} 通道 {k}：{worst:.4f}")

    def test_limits(self):
        flat, ref = 0.4 + 0.02 * texture(3).reshape(-1, 3), texture(4).reshape(-1, 3)
        self.assertLessEqual(np.diff(R.T.fit(flat, ref, 1), axis=1).max() * 32, 3.2 + 1e-6)        # 平得几乎没有反差：不硬拉
        self.assertLess(np.diff(R.T.fit(flat * 0.03, ref, 1), axis=1).max() * 32, 1.5)               # 几乎全黑：少动
        gray = R.T.fit(texture(6).reshape(-1, 3) * [1, 0.7, 0.5], ref, 0)
        self.assertTrue(np.allclose(gray[0], gray[1]) and np.allclose(gray[1], gray[2]))              # 只对明暗：三条一样
        half = [[0, 0.5], [0, 0.5], [0, 0.5]]
        self.assertTrue(np.allclose(R.T.chain(half, R.T.KNOTS[None] ** 2 * np.ones((3, 1))), (R.T.KNOTS / 2) ** 2, atol=1e-3))

    def test_text_and_bars_do_not_count(self):
        a = np.full((180, 320, 3), 60, np.uint8)
        b = a.copy()
        b[:24] = b[-24:] = 0                                                      # 原片有遮幅
        cv2.putText(b, "TITLE", (60, 100), cv2.FONT_HERSHEY_SIMPLEX, 1.5, (255, 255, 255), 3)
        x, y = R.T.gather([(a, b)])
        self.assertEqual((round(float(x.max()) * 255), round(float(y.max()) * 255), round(float(y.min()) * 255)), (60, 60, 60))
        self.assertGreater(R.T.gather([(a, b)], text=True)[1].max(), 0.9)

    def test_fit_writes_a_curve_per_shot(self):
        """原片两个镜头；我们的同样内容，一个灰一个暗。拟合后两个镜头都对得上，再跑一遍要先问清是不是带着旧曲线渲的。"""
        A, B = texture(1), texture(2)
        dull = [(A * 0.6 + 0.2, A), (B * 0.5, B)]
        self.ref = clip(self.d / "r.mp4", np.concatenate([np.stack([y] * 30) for _, y in dull]) * 255)
        ours = clip(self.d / "o.mp4", np.concatenate([np.stack([x] * 75) for x, _ in dull]) * 255, 60)
        (self.d / "app/src").mkdir(parents=True)
        out = self.run_tool("tone", "r.mp4", "--ours", ours)
        self.assertIn("黑位抬高", out)
        self.assertFalse((self.d / "app/src/grade.json").exists())                # 不加 --fit 只量不写
        self.assertIn("调后 2 个对得上", self.run_tool("tone", "r.mp4", "--ours", ours, "--fit", "--color", 1))
        g = json.loads((self.d / "app/src/grade.json").read_text(encoding="utf-8"))
        self.assertEqual(list(g), ["0.000", "1.250"])                             # 键是镜头起始秒，三位小数
        for key, (x, y) in zip(g, dull):
            c = np.array(g[key]["curve"])
            self.assertEqual(c.shape, (3, 33))
            done = R.T.stats(R.T.apply(x.reshape(-1, 3).astype(np.float32), c))
            self.assertFalse(R.T.off(done, R.T.stats(y.reshape(-1, 3).astype(np.float32))).any(), key)
        self.assertIn("--graded", self.run_tool("tone", "r.mp4", "--ours", ours, "--fit", ok=False))
        self.run_tool("tone", "r.mp4", "--ours", "r.mp4", "--fit", "--graded", "--color", 1, "--keys", "1.250")       # 已经调对了：旧曲线几乎不变
        again = json.loads((self.d / "app/src/grade.json").read_text(encoding="utf-8"))
        self.assertEqual(again["0.000"], g["0.000"])
        lo, hi = R.T.FIT_PCT[0], R.T.FIT_PCT[-1]
        xs = np.linspace(*np.percentile(B * 0.5, [lo, hi]), 30)
        self.assertLess(max(np.abs(np.interp(xs, R.T.KNOTS, p) - np.interp(xs, R.T.KNOTS, q)).max() for p, q in zip(again["1.250"]["curve"], g["1.250"]["curve"])), 0.02)

    def test_timeline_entries_as_keys(self):
        s = R.Side(numbered(self.d / "a.mp4", "24"))
        cues = [{"t": 1.0, "name": "拍一下", "scene": "drop"}, {"t": 2.0, "name": "cut → drop", "scene": "drop"}, {"t": 4.0, "name": "cut → end", "scene": "end"}]
        (self.d / "cues.json").write_text(json.dumps({"cues": cues}), encoding="utf-8")
        got = R.tone_spans(SimpleNamespace(cues=self.d / "cues.json", ref_start=0.0), s)
        self.assertEqual([x[:3] for x in got], [("0.000", 0, 47), ("drop", 48, 95), ("end", 96, 159)])


class FilmTest(RefTest):
    def test_side_by_side_video(self):
        a, b = numbered(self.d / "a.mp4", "24", 72), numbered(self.d / "b.mp4", "60", 180)
        ffmpeg("-y", "-i", a, "-f", "lavfi", "-i", "sine=440:r=48000:d=3", "-c:v", "copy", "-c:a", "aac", self.d / "s.mp4")
        self.run_tool("video", "s.mp4", "--ours", b, "--from", 1, "--to", 2, "--loops", 2, "--slow", 2, "--width", W, "-o", "v.mp4")
        v = video(self.d / "v.mp4")
        self.assertEqual((v.fps, v.count, v.matrix, v.audio, v.width, v.height), (24, 24 * 4, "bt709", True, 2 * W, H))
        for k, n in ((0, 24), (1, 25), (23, 47), (24, 24), (48, 24), (49, 24), (50, 25)):       # 两遍原速，再慢放一遍
            im = frame_at(self.d / "v.mp4", k)
            self.assertEqual((number(im[:, :W]), number(im[:, W:])), (n, int(n / 24 * 60)), f"第 {k} 帧")

    def test_motion(self):
        """同一支片子和自己比是 1；停住不动的片子判成比原片静；24 帧的原片不因为按 30 帧看而多出停住的帧。"""
        x = texture(8, 640, 180)
        fr = np.stack([x[:, 3 * k:3 * k + 320] for k in range(72)]) * 255
        a, still = clip(self.d / "a.mp4", fr), clip(self.d / "still.mp4", np.stack([fr[0]] * 180), 60)
        out = self.run_tool("motion", a, "--ours", a, "--bar", 1, "--flow")
        self.assertIn("  1.00  ", out)
        self.assertNotIn("←", out)
        self.assertIn(" 100/100", out)
        out = self.run_tool("motion", a, "--ours", still, "--seg", "一:0:1", "--seg", "二:1:1.5", "-o", "m.png")
        self.assertEqual(out.count("比原片静"), 2)
        self.assertGreater(pic(self.d / "m.png").shape[1], 1000)


if __name__ == "__main__":
    unittest.main()
