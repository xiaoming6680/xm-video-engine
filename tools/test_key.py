"""纯色底抠图（tools/assets/key.py）：py -3 -m unittest tools/test_key.py"""
import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent / "assets"))
import key as K  # noqa: E402


def scene(bg, soft=True):
    """纯色底上一个灰褐色的圆（三种底色它都不沾），边上有抗锯齿。返回图、真正的透明度。BGR，0–1。"""
    y, x = np.mgrid[:200, :300].astype(np.float32)
    d = 60 - np.hypot(x - 150, y - 100)
    a = np.clip(d + 0.5, 0, 1) if soft else (d > 0).astype(np.float32)
    c = np.array([0.25, 0.3, 0.35], np.float32)
    return (a[..., None] * c + (1 - a[..., None]) * np.array(bg, np.float32)).astype(np.float32), a


class Key(unittest.TestCase):
    def test_green_blue_magenta(self):
        for bg in ([0, 1, 0], [1, 0, 0], [1, 0, 1]):
            with self.subTest(bg=bg):
                im, a = scene(bg)
                out = K.key(im, K.ground(im)).astype(np.float32) / 255
                self.assertLess(np.abs(out[..., 3] - a).mean(), 0.01)
                self.assertEqual(out[0, 0, 3], 0)

    def test_no_green_fringe(self):
        im, a = scene([0, 1, 0])
        out = K.key(im, K.ground(im)).astype(np.float32) / 255
        edge = (out[..., 3] > 0.05) & (out[..., 3] < 0.95)
        self.assertTrue(edge.any())
        self.assertLessEqual(float((out[..., 1] - out[..., [0, 2]].max(2))[edge].max()), 0.02)

    def test_hard_edges_get_smoothed(self):
        im, _ = scene([0, 1, 0], soft=False)
        out = K.key(im, K.ground(im))[..., 3]
        self.assertGreater(((out > 10) & (out < 245)).sum(), 300)

    def test_canvas_stays(self):
        im, _ = scene([0, 1, 0])
        self.assertEqual(K.key(im, K.ground(im)).shape, (200, 300, 4))
        self.assertLess(K.trim(K.key(im, K.ground(im)), 8).shape[1], 200)

    def test_grey_ground_is_refused(self):
        im, _ = scene([0.5, 0.5, 0.5])
        with self.assertRaisesRegex(SystemExit, "不够纯"):
            K.key(im, K.ground(im))


if __name__ == "__main__":
    unittest.main()
