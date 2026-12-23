"""每个能直接跑的脚本（和它的每个子命令），--help 只打印说明：退出码 0，不联网、不下载、不往当前目录或引擎里写东西。

  python -m unittest tools/test_help.py
"""
import os
import re
import subprocess
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
# 第三方原样收录的、只在 Blender 里跑的，和测试自己，不在此列
SKIP = ("mgaudio", "vcsl", "blender", "__pycache__", ".venv")
# 断网：代理指到没人听的端口，git、pip、uv、huggingface 都不许联网
OFFLINE = {**{k: "http://127.0.0.1:9" for k in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy")},
           "NO_PROXY": "", "no_proxy": "", "GIT_ALLOW_PROTOCOL": "none", "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1", "PIP_NO_INDEX": "1", "UV_OFFLINE": "1",
           "PYTHONUTF8": "1", "PYTHONDONTWRITEBYTECODE": "1"}


def scripts() -> list[Path]:
    out = []
    for d in ("analysis", "tools", "tts"):
        for p in sorted((ROOT / d).rglob("*.py")):
            if p.name.startswith(("test_", "_")) or any(s in p.relative_to(ROOT).parts for s in SKIP):
                continue
            if "\nif __name__ == " in p.read_text(encoding="utf-8"):
                out.append(p)
    return out


def snapshot(d: Path) -> dict[str, tuple[int, int]]:
    """引擎里每个文件的大小和修改时间（不看依赖、输出这些大目录）。"""
    out = {}
    for base, dirs, files in os.walk(d):
        dirs[:] = [x for x in dirs if x not in ("node_modules", ".git", "out", "__pycache__") and not x.startswith(".venv")]
        for f in files:
            st = os.stat(os.path.join(base, f))
            out[os.path.join(base, f)] = (st.st_size, st.st_mtime_ns)
    return out


def run(p: Path, *args: str) -> tuple[subprocess.CompletedProcess, list[str]]:
    """在一个空目录里断网跑，返回结果和它在那个目录里留下的东西。"""
    with tempfile.TemporaryDirectory() as d:
        r = subprocess.run([sys.executable, str(p), *args], cwd=d, capture_output=True, text=True, encoding="utf-8", errors="replace",
                           env={**os.environ, **OFFLINE}, stdin=subprocess.DEVNULL, timeout=120)
        return r, [x.name for x in Path(d).iterdir()]


def commands(p: Path) -> list[tuple[str, ...]]:
    """这个脚本要试的写法：--help，有子命令的再加每个子命令的 --help（子命令有哪些，看它不认识时报的清单）。"""
    if "add_subparsers(" not in p.read_text(encoding="utf-8"):
        return [("--help",)]
    names = re.search(r"choose from (.+?)\)", run(p, "没有这个子命令")[0].stderr)       # 没有清单：脚本本身就跑不起来，试 --help 时会报出来
    return [("--help",), *((x.strip(" '"), "--help") for x in names[1].split(","))] if names else [("--help",)]


def problem(p: Path, args: tuple[str, ...]) -> str:
    try:
        r, left = run(p, *args)
    except subprocess.TimeoutExpired:
        return "两分钟没退出"
    if r.returncode:
        return f"退出码 {r.returncode}：{((r.stderr or r.stdout).strip().splitlines() or [''])[-1][:160]}"
    if left:
        return f"在当前目录写了 {left}"
    return "" if "usage:" in r.stdout and len(r.stdout) > (200 if len(args) == 1 else 60) else "没有打印用法说明"


class HelpTest(unittest.TestCase):
    def test_help_only_prints(self):
        files, before = scripts(), snapshot(ROOT)
        self.assertGreater(len(files), 40)
        with ThreadPoolExecutor(6) as ex:
            todo = [(p, args) for p, cs in zip(files, ex.map(commands, files)) for args in cs]
            bad = {f"{p.relative_to(ROOT).as_posix()} {' '.join(args)}": why for (p, args), why in zip(todo, ex.map(lambda x: problem(*x), todo)) if why}
        self.assertFalse(bad, "\n" + "\n".join(f"{k}：{v}" for k, v in bad.items()))
        self.assertGreater(len(todo), len(files) + 15, "子命令没找全")
        self.assertEqual({k for k, v in snapshot(ROOT).items() if before.get(k) != v}, set(), "跑 --help 动了引擎里的文件")


if __name__ == "__main__":
    unittest.main()
