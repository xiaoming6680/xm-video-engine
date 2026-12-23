"""tools/ffmpeg_path.py 里找 bun 的测试：假装装在各个地方，看找不找得到。

  python -m unittest tools/test_ffmpeg_path.py
"""
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import ffmpeg_path as F  # noqa: E402


class FindBun(unittest.TestCase):
    def setUp(self):
        t = tempfile.TemporaryDirectory(prefix="找!")
        self.addCleanup(t.cleanup)
        self.d = Path(t.name)
        env = {"PATH": str(self.d / "空"), "APPDATA": str(self.d / "Roaming"), "LOCALAPPDATA": str(self.d / "Local"), "PATHEXT": ".COM;.EXE;.BAT;.CMD"}
        for p in (mock.patch.dict(os.environ, env, clear=True), mock.patch.object(Path, "home", return_value=self.d / "家")):
            p.start()
            self.addCleanup(p.stop)

    def put(self, *parts: str) -> Path:
        p = self.d.joinpath(*parts)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(b"")
        return p

    def test_nothing_installed(self):
        self.assertEqual(F.find_bun(), "bun")

    def test_installed_from_inside_a_store_app(self):
        """在商店版应用里 npm i -g 的 bun：%APPDATA%/npm 里看不到，要到那个应用自己的 AppData 找；.cmd 只是壳，给真正的 exe。"""
        npm = ("Local", "Packages", "App_x", "LocalCache", "Roaming", "npm")
        self.put(*npm, "bun.cmd")
        exe = self.put(*npm, "node_modules", "bun", "bin", "bun.exe")
        self.assertEqual(Path(F.find_bun()), exe)

    def test_normal_places_come_first(self):
        self.put("Local", "Packages", "App_x", "LocalCache", "Roaming", "npm", "bun.cmd")
        cmd = self.put("Roaming", "npm", "bun.cmd")
        self.assertEqual(Path(F.find_bun()), cmd)
        own = self.put("家", ".bun", "bin", "bun.exe")
        self.assertEqual(Path(F.find_bun()), own)
        os.environ["BUN_INSTALL"] = str(self.d / "别处")
        self.assertEqual(Path(F.find_bun()), own)                       # 写了但没有：接着往下找
        self.assertEqual(Path(F.find_bun()), own)
        there = self.put("别处", "bin", "bun.exe")
        self.assertEqual(Path(F.find_bun()), there)


if __name__ == "__main__":
    unittest.main()
