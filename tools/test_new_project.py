"""tools/new_project.py 的测试：建到临时目录里，看复制了什么、写了什么。

  python -m unittest tools/test_new_project.py
"""
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import new_project as N  # noqa: E402


class PythonCommand(unittest.TestCase):
    """文档里写的 Python 命令要真能跑。"""

    def pick(self, installed: dict[str, str]) -> str:
        """installed：命令 → 跑起来打印什么（占位程序什么也不打印，还会报错）。"""
        run = lambda cmd, **k: subprocess.CompletedProcess(cmd, 0, installed.get(cmd[0], ""), "")  # noqa: E731
        with mock.patch.object(N.shutil, "which", lambda c: c if c in installed else None), mock.patch.object(N.subprocess, "run", run):
            return N.python_command()

    def test_choices(self):
        ver = f"py -{sys.version_info.major}.{sys.version_info.minor}"
        self.assertEqual(self.pick({"python": "42\n", "py": "42\n"}), "python")
        self.assertEqual(self.pick({"python": "", "py": "42\n"}), ver)          # python 是商店的占位程序
        self.assertEqual(self.pick({"python3": "42\n"}), "python3")
        self.assertIn(Path(sys.executable).name, self.pick({}))


class Make(unittest.TestCase):
    def setUp(self):
        t = tempfile.TemporaryDirectory(prefix="新!")
        self.addCleanup(t.cleanup)
        self.d = Path(t.name)

    def test_claude_md_uses_that_command(self):
        with mock.patch.object(N, "python_command", lambda: "py -3.99"), mock.patch.object(sys, "argv", ["x", str(self.d / "片_Film")]), \
                mock.patch("builtins.print"):
            N.main()
        text = (self.d / "片_Film/CLAUDE.md").read_text(encoding="utf-8")
        self.assertIn(f"`py -3.99 {N.BASE.as_posix()}/tools/film.py add`", text)
        self.assertNotIn("`python ", text)

    def test_private_plates_stay_home(self):
        """app/public/_plates_* 是本机试渲的图，不跟着新项目走。"""
        src = self.d / "app/public"
        for name in ("_plates_a", "textures"):
            (src / name).mkdir(parents=True)
            (src / name / "x.png").write_bytes(b"x")
        N.copy_dir(self.d / "app", self.d / "片/app", N.SKIP_APP)
        self.assertEqual([p.name for p in (self.d / "片/app/public").iterdir()], ["textures"])


if __name__ == "__main__":
    unittest.main()
