"""tools/blender/ 的测试：用处理器实渲核对，96×54，一次几秒，不占显卡。

  BLENDER=<blender 的路径> python -m unittest tools/test_blender.py   （blender 在 PATH 里就不用写；没有 Blender 时标成跳过）
"""
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

import numpy as np

TOOLS = Path(__file__).resolve().parent
BLENDER = os.environ.get("BLENDER") or shutil.which("blender")

SHOTS = '''
import math
import lib

LOW = dict(samples=16, threshold=0.0, min_samples=0, denoise=False)


def slab(S):
    """一块斜着的发光平板：边上的像素只盖住一部分。"""
    lib.plane('p', 2.2, 1.0, mat=lib.emission_mat('e', '#E0A060', 1.6), rot=(math.pi / 2, 0.12, 0))


def pane(S):
    """一块很光的玻璃板，正对镜头映出一盏灯：高光很亮，玻璃本身几乎全透。"""
    lib.plane('glass', 1.6, 1.6, mat=lib.principled('g', '#FFFFFF', 0.08, trans=1.0, ior=1.5), rot=(math.pi / 2, 0, 0))
    lib.area('lamp', (0, -6, 0.6), (0, 0, 0), 0.5, 400)


def front(S, t):
    return {'cam': dict(eye=(0, -6, 0), target=(0, 0, 0), lens=50, fstop=64)}


def shot(build, at, **render):
    return lambda P: dict(id='', t0=0.0, t1=0.05, fps=60, res=(96, 54), build=build, at=at, render={**LOW, **render})


SHOTS = {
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
        cls.env = {**os.environ, "BLENDER_DEVICE": "CPU", "PYTHONUTF8": "1"}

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


if __name__ == "__main__":
    unittest.main()
