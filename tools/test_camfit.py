"""tools/blender/camfit.py 的测试：已知机位投出带误差的读点，反解回来和真值比。

  python -m unittest tools/test_camfit.py
"""
import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path

import cv2
import numpy as np
from scipy.spatial.transform import Rotation

sys.path.insert(0, str(Path(__file__).resolve().parent / "blender"))
import camfit  # noqa: E402
from cam_project import project  # noqa: E402

RES, FPS = (1920, 1080), 24
# 标尺：一段 2 米宽、2.4 米高、6 米深的框（角点加几个中点），Z 向上，往 +Y 走
RULER = {f"{n}{y}": [x, float(y), z] for y in (0, 2, 4, 6) for n, x, z in (("a", -1.0, 0.0), ("b", 1.0, 0.0), ("c", 1.0, 2.4), ("d", -1.0, 2.4))}


def truth(t, zoom=False):
    """一条推进、同时横移转头的镜头：cam.json 的一行。"""
    eye = np.array([0.5 * np.sin(1.3 * t), -5.0 + 1.6 * t + 0.3 * t * t, 1.3 + 0.15 * t])
    look = np.array([0.4 - 0.5 * t, 4.0, 1.1]) - eye
    f = look / np.linalg.norm(look)
    r = np.cross(f, [0, 0, 1.0])
    r /= np.linalg.norm(r)
    u = np.cross(r, f)
    a = np.radians(3.0 * t)  # 慢慢歪一点
    R = np.stack([r * np.cos(a) + u * np.sin(a), -r * np.sin(a) + u * np.cos(a), -f], 1)
    lens = 32.0 * (1 + 0.5 * t) if zoom else 32.0
    return {"p": eye.tolist(), "q": Rotation.from_matrix(R).as_quat().tolist(), "lens": lens, "fov": float(np.degrees(2 * np.arctan(RES[1] / 2 / (lens / 36 * RES[0]))))}


def seen(frames, noise=1.0, zoom=False, few=(), world=RULER, seed=3):
    """各帧读到的点：在画面里的才读得到；few 里的帧只读得到三个。"""
    rng, out = np.random.default_rng(seed), {}
    for f in frames:
        row, got = truth(f / FPS, zoom), {}
        for k, X in world.items():
            v = project(row, RES, X)
            if v and 0 < v[0] < RES[0] and 0 < v[1] < RES[1]:
                got[k] = [v[0] + rng.normal() * noise, v[1] + rng.normal() * noise]
        out[str(f)] = dict(list(got.items())[:3]) if f in few else got
    return {"fps": FPS, "res": list(RES), "world": world, "frames": out, "lines": [["a0", "a6"], ["b0", "b6"], ["a4", "b4"]]}


class CamFit(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="机位!")
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name)

    def fit(self, data, *argv):
        (self.dir / "p.json").write_text(json.dumps(data), encoding="utf-8")
        with contextlib.redirect_stdout(io.StringIO()) as log:
            camfit.main([str(self.dir / "p.json"), "-o", str(self.dir / "cam.json"), *argv])
        self.log = log.getvalue()
        return json.loads((self.dir / "cam.json").read_text(encoding="utf-8"))

    def off(self, cam, zoom=False):
        """解出来的机位每 60 分之一秒和真值比：标尺投到画面上差几个像素、机位差几米、焦距差几成。"""
        px, pos, lens = [], [], []
        for row in cam["frames"]:
            true = truth(row["f"] / 60, zoom)
            pos.append(np.linalg.norm(np.array(row["p"]) - true["p"]))
            lens.append(abs(row["lens"] / true["lens"] - 1))
            for X in RULER.values():
                a, b = project(row, RES, X), project(true, RES, X)
                if a and b and 0 < b[0] < RES[0] and 0 < b[1] < RES[1]:
                    px.append(np.hypot(a[0] - b[0], a[1] - b[1]))
        return np.percentile(px, 95), max(pos), max(lens)

    def test_recovers_a_moving_camera(self):
        """隔几帧读一次、读点带 1 像素误差、有两帧只看得到三个点：中间没读过的帧也对得上。"""
        cam = self.fit(seen(range(0, 37, 4), few=(12, 24)))
        self.assertEqual((cam["axes"], cam["fps"], cam["first"], len(cam["frames"])), ("blender", 60, 0, 91))
        px, pos, lens = self.off(cam)
        self.assertLess(px, 3.0)
        self.assertLess(pos, 0.03)  # 离标尺约 8 米
        self.assertLess(lens, 0.02)

    def test_zoom_and_known_lens(self):
        px, pos, lens = self.off(self.fit(seen(range(0, 25, 3), zoom=True), "--zoom"), zoom=True)
        self.assertLess(px, 4.0)
        self.assertLess(lens, 0.05)
        cam = self.fit(seen(range(0, 25, 4)), "--lens", "32")
        self.assertEqual({r["lens"] for r in cam["frames"]}, {32.0})
        self.assertLess(self.off(cam)[1], 0.05)

    def test_a_ruler_that_moves_gives_world_points_per_frame(self):
        d = seen(range(0, 25, 4))
        world = d.pop("world")
        d["frames"] = {f: {k: [*v, *world[k]] for k, v in got.items()} for f, got in d["frames"].items()}
        self.assertLess(self.off(self.fit(d))[0], 3.0)

    def test_says_when_the_lens_cannot_be_told(self):
        """点全在一个正对镜头的平面上：远近和焦距分不开，要说出来。"""
        flat = {f"p{i}{j}": [i - 1.0, 6.0, j * 0.6 + 0.2] for i in range(3) for j in range(3)}
        d = {"fps": FPS, "res": list(RES), "world": flat, "frames": {}}
        rng = np.random.default_rng(1)
        for f in (0, 4, 8):
            row = {**truth(0), "p": [0, -6.0 + 0.02 * f, 1.0], "q": Rotation.from_euler("x", 90, degrees=True).as_quat().tolist()}
            d["frames"][str(f)] = {k: (np.array(project(row, RES, X)[:2]) + rng.normal(size=2)).tolist() for k, X in flat.items()}
        self.fit(d)
        self.assertIn("焦距没定住", self.log)

    def test_sheet_draws_the_ruler_back(self):
        d = seen((0, 8), noise=0)
        img = np.full((RES[1], RES[0], 3), 60, np.uint8)
        cv2.imencode(".jpg", img)[1].tofile(self.dir / "00008.jpg")
        self.fit(d, "--sheet", str(self.dir / "核对.jpg"), "--images", str(self.dir / "#####.jpg"))
        s = cv2.imdecode(np.fromfile(self.dir / "核对.jpg", np.uint8), 1)
        self.assertEqual(s.shape, (540, 1920, 3))
        self.assertIn("00000.jpg", self.log)  # 没有底图的那一帧要说
        x, y, _ = project(truth(0), RES, RULER["b4"])
        self.assertGreater(int(s[round(y / 2) - 6:round(y / 2) + 7, round(x / 2) - 6:round(x / 2) + 7, 1].max()), 180)  # 线框叉在该在的地方

    def test_bad_input_is_explained(self):
        for bad in ({"frames": {"0": {"zz": [1, 2]}}}, {"frames": {"0": {"a0": [1, 2]}}}):
            with self.assertRaises(SystemExit):
                self.fit({"fps": 24, "res": list(RES), "world": RULER, **bad})


if __name__ == "__main__":
    unittest.main()
