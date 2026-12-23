"""tools/ref.py 的 sweep、cuts、beats 的测试：片子都现做，哪几帧动过手脚是知道的，看它点不点得出来。

  python -m unittest tools/test_ref_compare.py
"""
import json
import re
import sys
import unittest
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import ref as R  # noqa: E402
import test_ref  # noqa: E402
from test_ref import clip, texture  # noqa: E402


class SweepTest(test_ref.RefTest):
    """24 帧的原片和 60 帧的成片逐帧比，只有动过手脚的那几帧被点名。"""

    def test_finds_the_tinted_and_the_blurred_frames(self):
        x, y = ((texture(s, 640, 360) * 255).astype(np.uint8) for s in (1, 2))
        x[100:160, 200:330] = y[200:260, 100:230] = 240                                         # 一块白的高光
        a = np.array([x if n < 36 else y for n in range(72)])
        b = []
        for k in range(180):
            im, t = a[min(71, int(k / 60 * 24 + 1e-6))].copy(), k / 60
            if 0.5 <= t < 0.75:
                im = (im * [1.0, 0.3, 0.3]).astype(np.uint8)                                     # 第 12–17 帧：白的染红了
            if 2.0 <= t < 2.25:
                im = cv2.GaussianBlur(im, (0, 0), 6)                                             # 第 48–53 帧：糊了
            b.append(im)
        ref, ours = clip(self.d / "a.mp4", a), clip(self.d / "b.mp4", np.array(b), 60)
        out = self.run_tool("sweep", ref, "--ours", ours)
        self.assertRegex(out, r"== 原片高光是白的，我们染了色：6 帧\n   #12–17（0\.50s，第 1 个镜头第 13 帧起）")
        self.assertRegex(out, r"== 比原片糊：6 帧\n   #48–53（2\.00s，第 2 个镜头第 13 帧起）")
        self.assertIn("== 原片高光有颜色，我们是白的：0 帧", out)
        self.assertRegex(out, r"放大看：python tools/ref\.py pair .*a\.mp4 12:17 --ours")
        data = json.loads((self.d / "out/ref/a_sweep.json").read_text(encoding="utf-8"))
        self.assertEqual((data["first"], len(data["ref"]), len(data["ours"][0])), (0, 72, 5))
        self.assertIn("没有差得明显的帧", self.run_tool("sweep", ref, "--ours", ref))
        self.assertIn("原片 #24–47", self.run_tool("sweep", ref, "--ours", ours, "--from", "1", "--to", "2"))

    def test_black_borders_are_left_out(self):
        im = (texture(3) * 255).astype(np.uint8)
        im[:20], im[-24:], im[:, :10] = 0, 0, 0
        for got, want in zip(R.W.live_box([im, im]), (10, 20, 320, 156)):
            self.assertAlmostEqual(got, want, delta=1)
        self.assertEqual(R.W.live_box([im * 0]), (0, 0, 320, 180))


class CutsTest(test_ref.RefTest):
    def test_a_cut_that_is_two_frames_late(self):
        a, b = (np.array([np.roll(texture(s), n, axis=1) for n in range(24)]) * 255 for s in (1, 2))
        (self.d / "refs/片").mkdir(parents=True)
        film, f = clip(self.d / "refs/片/ref.mp4", np.concatenate([a, b])), self.d / "refs/片/shots.json"
        self.assertIn("核对了 1 个切点，0 个可能差", self.run_tool("cuts", film))                 # 没有切点表就现查一遍
        t = json.loads(f.read_text(encoding="utf-8"))
        self.assertEqual(t["shots"][1]["first"], 24)
        t["shots"][0]["last"], t["shots"][1]["first"] = 25, 26                                   # 切点记晚了两帧
        f.write_text(json.dumps(t), encoding="utf-8")
        self.assertRegex(self.run_tool("cuts", film), r"切点 #26.*第 24 帧更像后一镜.*第 25 帧更像后一镜.*切点像是在 #24")


class BeatsTest(test_ref.RefTest):
    def test_grey_wiped_crushed_dotted(self):
        """切过来头两帧是灰的、第三帧只有右边有颜色、第四帧压黑；切走前两帧有一格一格的亮点。"""
        a, b = ((texture(s, 1280, 720) * 255).astype(np.float32) for s in (1, 2))
        y, x = np.mgrid[:720, :1280]
        dots = 1 + 1.5 * (np.hypot(x % 10 - 4.5, y % 10 - 4.5) < 2)[..., None]
        grey = np.repeat((b @ np.float32([0.2126, 0.7152, 0.0722]))[..., None], 3, axis=2)
        side = np.where((x > 850)[..., None], b, grey)
        film = clip(self.d / "a.mp4", np.clip(np.array([a] * 22 + [a * 0.5 * dots] * 2 + [grey, grey, side, np.maximum(b - 90, 0)] + [b] * 20), 0, 255))
        shot = {"start": 0, "end": 0, "settle": {}}
        f = self.d / "refs/a/shots.json"
        f.parent.mkdir(parents=True)
        f.write_text(json.dumps({"shots": [{"i": 1, "first": 0, "last": 23, "how": "片头", **shot}, {"i": 2, "first": 24, "last": 47, "how": "切", **shot}]}), encoding="utf-8")
        out = self.run_tool("beats", film, "--before", 4, "--after", 8)
        line = {int(m[1]): m[2] for m in re.finditer(r"^ +([+-]\d+)  #\d+  (.+)$", out, re.M)}
        self.assertEqual(sorted(line), [-2, -1, 0, 1, 2, 3], out)
        for k in (-2, -1):
            self.assertIn("间隔 10 像素", line[k])
        for k in (0, 1):
            self.assertRegex(line[k], r"去色 (9\d|100)%")
        self.assertRegex(line[2], r"去色 左中右 (9\d|100)% / (9\d|100)% / \d%")
        self.assertRegex(line[3], r"压黑 (8|9|10)[05] 级")
        self.assertIn("1 个切点", out)
        self.assertEqual(len(json.loads((self.d / "out/ref/a_beats.json").read_text(encoding="utf-8"))), 12)


if __name__ == "__main__":
    unittest.main()
