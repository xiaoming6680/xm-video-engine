"""查怎么用：说明都写在各文件开头，这里把它们列出来、按词搜，不用整篇读文档。"""
import re
from pathlib import Path

ENGINE = Path(__file__).resolve().parents[2]
# 先看的几个放前面，其余按名字排
FIRST = ["shot", "moods", "rows", "backdrops", "actor", "develop", "effects", "textmoves", "marks", "layers", "plate", "look", "scene"]


def folders(root: Path) -> list[tuple[str, Path]]:
    """项目里复制了一份就看项目的（可能改过），没有就看引擎的。"""
    app = root / "app/src/engine" if (root / "app/src/engine").is_dir() else ENGINE / "app/src/engine"
    return [("app", app), ("app", ENGINE / "app/src/library/kit"), ("app", ENGINE / "app/src/library/engine"), ("tools", ENGINE / "tools"), ("tools", ENGINE / "tools/qa"), ("tools", ENGINE / "tools/assets"), ("tools", ENGINE / "tools/blender"), ("tools", ENGINE / "analysis")]


def header(p: Path) -> str:
    """文件开头那段说明。"""
    s = p.read_text(encoding="utf-8")
    if p.suffix == ".py":
        m = re.match(r'(?:#[^\n]*\n)*\s*"""(.*?)"""', s, re.S)
        return m.group(1).strip() if m else ""
    out = []
    for line in s.splitlines():
        if not line.startswith("//"):
            break
        out.append(line[2:].removeprefix(" "))
    return "\n".join(out).strip()


def modules(root: Path) -> dict[str, Path]:
    out: dict[str, Path] = {}
    for _, d in folders(root):
        for p in sorted(d.glob("*.ts" if "src" in d.parts else "*.py")):
            if not p.stem.startswith(("_", "test")) and p.stem not in out and header(p):
                out[p.stem] = p
    return {k: out[k] for k in [*[f for f in FIRST if f in out], *sorted(set(out) - set(FIRST))]}


def run(root: Path, word: str | None, py: str) -> int:
    mods = modules(root)
    if not word:
        for name, p in mods.items():
            print(f"  {name:<16}{header(p).splitlines()[0][:96]}")
        print(f"\n下一步：{py} mv.py api <模块名> 看它怎么用，比如 shot（镜头表）、moods（情境）、rows（写字）、effects（全部效果）；写别的词就搜")
        return 0
    if word in mods:
        print(f"{mods[word]}\n\n{header(mods[word])}")
        return 0
    hits = 0
    for name, p in mods.items():
        lines = [x.strip() for x in header(p).splitlines() if word.lower() in x.lower()]
        for x in lines[:4]:
            print(f"  {name:<14}{x[:170]}")
        hits += len(lines[:4])
        if hits > 40:
            break
    print(f"\n{'下一步：' + py + ' mv.py api <左边的模块名> 看全文' if hits else f'说明里没有「{word}」。换个说法（画面上看到的样子，比如 雾、撕裂、散成点），或者 {py} mv.py api 列出全部模块'}")
    return 0 if hits else 1
