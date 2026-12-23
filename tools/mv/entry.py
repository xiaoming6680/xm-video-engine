"""给项目写 Agent 的入口：AGENTS.md（各家都认的主文件）、CLAUDE.md（Claude Code 指过去）、Trae 的规则、mv.py（转到引擎的总命令）。"""
from pathlib import Path

TRAE = """---
alwaysApply: true
---
开工前先完整读项目根目录的 AGENTS.md，照它做。第一条回复先贴 {py} mv.py flow 打印的制作流程。不知道下一步做什么，就运行 {py} mv.py next。
"""
SHIM = '''"""转到引擎的总命令：{py} mv.py next 看走到哪一步、下一步敲什么。引擎挪了位置就改下面这一行，或者设环境变量 MV_ENGINE。"""
import os
import runpy
import sys
from pathlib import Path

ENGINE = Path(os.environ.get("MV_ENGINE") or r"{engine}")
if not (ENGINE / "mv.py").is_file():
    sys.exit(f"找不到引擎：{{ENGINE}}。改这个文件里的 ENGINE，或者设环境变量 MV_ENGINE")
sys.argv[0] = str(ENGINE / "mv.py")
runpy.run_path(str(ENGINE / "mv.py"), run_name="__main__")
'''


def files(name: str, engine: Path, py: str) -> dict[str, str]:
    """要写哪些文件：相对路径 → 内容。py 是这台电脑上能跑的 Python 命令。"""
    notes = engine / "docs/本机"
    local = f"\n本机记录：`{notes.as_posix()}/` 里的 `少返工.md`、`看参考片和审片.md` 开工前看一眼（`旧_不用读/` 不用读）。" if notes.is_dir() else ""
    return {
        "AGENTS.md": (Path(__file__).with_name("AGENTS.project.md")).read_text(encoding="utf-8").format(name=name, py=py, engine=engine.as_posix(), local=local),
        "CLAUDE.md": "@AGENTS.md\n",
        ".trae/rules/mv.md": TRAE.format(py=py),
        "mv.py": SHIM.format(py=py, engine=engine),
    }
