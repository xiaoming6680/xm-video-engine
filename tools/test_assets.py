"""tools/assets/ 里不用模型的脚本：旧的参数写法都还认。图都现画。

  python -m unittest tools/test_assets.py
"""
import subprocess
import sys
import unittest
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_frames import Temp  # noqa: E402
from frames import imread, imwrite  # noqa: E402

ASSETS = Path(__file__).resolve().parent / "assets"


class AssetsTest(Temp):
    def run_tool(self, name, *args, ok=True):
        r = subprocess.run([sys.executable, str(ASSETS / name), *map(str, args)], cwd=self.d, capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(r.returncode == 0, ok, r.stdout + r.stderr)
        return r.stdout + r.stderr

    def test_props_holes(self):
        """圆环：不加 --holes 中间的白底留着；数写不写、名字写在前面还是后面都行；比洞大的 MIN 不抠。"""
        im = np.full((200, 200, 3), 255, np.uint8)
        cv2.circle(im, (100, 100), 60, (40, 90, 200), 30, cv2.LINE_AA)
        imwrite(self.d / "art/raw/圆环.png", im)
        for args, clear in ((("圆环",), False), (("圆环", "--holes"), True), (("--holes", "圆环"), True), (("--holes", "300", "圆环"), True), (("圆*", "--holes", "90000"), False)):
            self.run_tool("props.py", *args)
            a = imread(self.d / "assets/props/圆环.png", cv2.IMREAD_UNCHANGED)[..., 3]
            self.assertEqual(int(a[a.shape[0] // 2, a.shape[1] // 2]), 0 if clear else 255, args)
        self.assertIn("--fix 要和 --holes 一起用", self.run_tool("props.py", "圆环", "--fix", ok=False))
        self.run_tool("props.py", "--holes", "圆环", "--fix")                     # 只改已经做好的那张
        self.assertEqual(int(imread(self.d / "assets/props/圆环.png", cv2.IMREAD_UNCHANGED)[90, 90, 3]), 0)

    def test_clean_alpha_erode(self):
        """--erode 写在文件前面、后面都行；收得越多，留下的越小。"""
        im = np.zeros((120, 120, 4), np.uint8)
        cv2.circle(im, (60, 60), 40, (200, 100, 50, 255), -1, cv2.LINE_AA)
        area = []
        for args in (("--erode", 0, "a.png"), ("--erode", 2, "a.png"), ("a.png",), ("a.png", "--erode", 5)):
            imwrite(self.d / "a.png", im)
            self.run_tool("clean_alpha.py", *args)
            area.append(int((imread(self.d / "assets/clean/a.png", cv2.IMREAD_UNCHANGED)[..., 3] > 127).sum()))
        self.assertTrue(area[0] > area[1] == area[2] > area[3], area)


if __name__ == "__main__":
    unittest.main()
