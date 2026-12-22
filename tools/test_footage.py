"""tools/footage.py 的测试：不误删目录里原有的图、颜色不偏、抽的正是那几帧。片子用 ffmpeg 现做。

  python -m unittest tools/test_footage.py
"""
import json
import os
import subprocess
import sys
import unittest
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_frames import Temp, bars, number, numbered, worst  # noqa: E402

TOOL = Path(__file__).resolve().parent / "footage.py"


class FootageTest(Temp):
    def run_tool(self, *args, ok=True):
        r = subprocess.run([sys.executable, str(TOOL), *map(str, args)], cwd=self.d, capture_output=True, text=True, encoding="utf-8",
                           env={**os.environ, "PYTHONUTF8": "1"})
        self.assertEqual(r.returncode == 0, ok, r.stdout + r.stderr)
        return r.stdout + r.stderr

    def names(self, d):
        return sorted(p.name for p in d.iterdir())

    def test_other_pictures_survive(self):
        src, out = numbered(self.d / "a.mp4", n=12), self.d / "照片"
        out.mkdir()
        for n in ("合影.jpg", "logo.png"):
            (out / n).write_bytes(b"mine")
        msg = self.run_tool(src, "--out", out, ok=False)
        self.assertIn("合影.jpg", msg)
        self.assertEqual(self.names(out), ["logo.png", "合影.jpg"])                # 原有的还在，也没往里写东西
        self.assertEqual((out / "合影.jpg").read_bytes(), b"mine")

    def test_rerun_replaces_only_its_own_frames(self):
        src, out = numbered(self.d / "a.mp4", n=24), self.d / "assets/footage/clip"
        self.run_tool(src, "--name", "clip")
        self.assertEqual(len(list(out.glob("*.jpg"))), 24)
        (out / "track_point.json").write_text("{}", encoding="utf-8")              # 跟踪结果写在帧目录里，重抽时留着
        self.run_tool(src, "--name", "clip", "--to", "0.25", "--png")
        self.assertEqual(self.names(out), [f"{i:05d}.png" for i in range(1, 7)] + ["meta.json", "track_point.json"])
        self.assertEqual(json.loads((out / "meta.json").read_text(encoding="utf-8"))["last"], 6)
        (self.d / "坏.mp4").write_bytes(b"not a video")
        self.run_tool(self.d / "坏.mp4", "--name", "clip", ok=False)               # 没抽成：上一次的帧还在
        self.assertEqual(len(list(out.glob("*.png"))), 6)

    def test_colours(self):
        for tag in ("bt709", "unknown"):
            self.run_tool(bars(self.d / f"{tag}.mp4", 1280, 720, "bt709", tag), "--name", tag)
            im = np.asarray(Image.open(self.d / "assets/footage" / tag / "00001.jpg").convert("RGB"))
            self.assertLessEqual(worst(im), 5, f"标签 {tag}")

    def test_range_size_and_rate(self):
        src, out = numbered(self.d / "a.mp4"), self.d / "assets/footage"
        self.run_tool(src, "--name", "r", "--from", "1.02", "--to", "2")
        meta = json.loads((out / "r/meta.json").read_text(encoding="utf-8"))
        self.assertEqual((meta["first"], meta["last"], meta["fps"], meta["width"], meta["height"]), (1, 24, 24, 320, 64))
        got = [number(np.asarray(Image.open(out / f"r/{i:05d}.jpg").convert("L"))) for i in (1, 2, 24)]
        self.assertEqual(got, [24, 25, 47])                                        # 1.02 秒时屏幕上是第 24 帧
        self.run_tool(src, "--name", "f", "--from", "1", "--to", "2", "--fps", "30", "--width", "160")
        got = [number(np.asarray(Image.open(out / f"f/{i + 1:05d}.jpg").convert("L"))) for i in range(30)]
        self.assertEqual(got, [24 + int(i / 30 * 24 + 1e-6) for i in range(30)])   # 每个时刻取屏幕上正显示的那一帧
        self.assertEqual(Image.open(out / "f/00001.jpg").size, (160, 32))

    def test_test_clip(self):
        self.run_tool("--test", "demo", "--width", "320")
        meta = json.loads((self.d / "assets/footage/demo/meta.json").read_text(encoding="utf-8"))
        self.assertEqual((meta["last"], meta["fps"], meta["width"], meta["height"]), (120, 30, 320, 180))


if __name__ == "__main__":
    unittest.main()
