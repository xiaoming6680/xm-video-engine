"""requirements.txt 和 analysis/、tools/ 里真正用到的第三方包对得上：不漏，也不多。

  python -m unittest tools/test_requirements.py
"""
import ast
import re
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DIST = {"cv2": "opencv-python-headless", "PIL": "pillow", "audio_separator": "audio-separator", "fontTools": "fonttools"}   # import 的名字和包名不一样的
NOT_OURS = ("audio", "blender", ".venv", "__pycache__")      # 配乐、Blender 有自己的环境，不看它们用了什么
PROBED = {"torchvision",                                         # roto.py 只看它在不在，在也不用
          "onnxruntime"}                                        # audio-separator[cpu] 带着


def imported() -> dict[str, str]:
    """第三方模块 → 在哪个文件里用到。"""
    every = [p for d in ("analysis", "tools") for p in (ROOT / d).rglob("*.py")]
    ours, out = {p.stem for p in every} | {p.parent.name for p in every if p.name == "__init__.py"}, {}
    for p in every:
        if any(x in p.relative_to(ROOT).parts for x in NOT_OURS):
            continue
        for n in ast.walk(ast.parse(p.read_text(encoding="utf-8"))):
            names = [a.name for a in n.names] if isinstance(n, ast.Import) else [n.module] if isinstance(n, ast.ImportFrom) and n.module and not n.level else []
            for m in {x.split(".")[0] for x in names} - ours - PROBED - set(sys.stdlib_module_names):
                out[m] = p.relative_to(ROOT).as_posix()
    return out


class RequirementsTest(unittest.TestCase):
    def test_every_import_is_listed(self):
        text = (ROOT / "requirements.txt").read_text(encoding="utf-8")
        name = lambda line: re.match(r"[A-Za-z0-9_-]+", line)[0].lower().replace("_", "-")  # noqa: E731
        must = {name(x) for x in text.splitlines() if x.strip() and not x.startswith("#")}
        extra = {name(m) for m in re.findall(r"^#\s+(\w+)>=", text, re.M)}                   # 写在注释里、用到才装的
        used = {DIST.get(m, m).lower().replace("_", "-"): f for m, f in imported().items()}
        self.assertFalse({k: f for k, f in used.items() if k not in must | extra}, "用到了但没写进 requirements.txt")
        self.assertFalse((must | extra) - set(used), "写进了 requirements.txt 但没有地方用")


if __name__ == "__main__":
    unittest.main()
