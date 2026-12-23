"""查环境：每一项说清有没有、干什么用、没有怎么装。只用标准库，什么都没装时也能跑。"""
import importlib.util
import os
import platform
import shutil
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

ENGINE = Path(__file__).resolve().parents[2]
PIP_CN = "https://pypi.tuna.tsinghua.edu.cn/simple"
NPM_CN = "https://registry.npmmirror.com"
# import 名 → pip 名
CORE = {"numpy": "numpy", "scipy": "scipy", "cv2": "opencv-python-headless", "PIL": "Pillow", "matplotlib": "matplotlib"}
SONG = {"soundfile": "soundfile", "librosa": "librosa", "numba": "numba", "torch": "torch", "torchaudio": "torchaudio", "audio_separator": "audio-separator[cpu]", "pypinyin": "pypinyin"}


@dataclass
class Item:
    name: str
    ok: bool
    note: str            # 找到了：版本、位置；没找到：干什么用的
    fix: list[str]       # 装它的命令；空的 = 要人自己装
    must: bool = True    # 没有它就做不了片


def python_cmd() -> str:
    """在这台电脑上怎么敲 Python：python 是商店的占位程序时（Windows 常见）写 py -3.x。"""
    if os.name != "nt":
        return "python3" if shutil.which("python3") else "python"
    hit = shutil.which("python")
    if hit and "WindowsApps" not in hit:
        return "python"
    return f"py -{sys.version_info.major}.{sys.version_info.minor}" if shutil.which("py") else f'"{sys.executable}"'


def missing(mods: dict[str, str]) -> list[str]:
    return [pip for mod, pip in mods.items() if importlib.util.find_spec(mod) is None]


def browser() -> str | None:
    """Edge 或 Chrome：渲染要用它的 WebGL。"""
    env = [os.environ.get(k, "") for k in ("PROGRAMFILES(X86)", "PROGRAMFILES", "LOCALAPPDATA")]
    spots = [Path(b) / p for b in env if b for p in ("Microsoft/Edge/Application/msedge.exe", "Google/Chrome/Application/chrome.exe")]
    spots += [Path("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"), Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")]
    return next((str(p) for p in spots if p.exists()), None) or next((h for h in map(shutil.which, ("microsoft-edge", "google-chrome", "chromium", "chromium-browser")) if h), None)


def version(cmd: list[str]) -> str:
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=20)
        return (r.stdout or r.stderr).strip().splitlines()[0][:80] if r.returncode == 0 else ""
    except (OSError, subprocess.TimeoutExpired, IndexError):
        return ""


def survey(cn: bool = False, app: Path | None = None) -> list[Item]:
    pip = [sys.executable, "-m", "pip", "install", *(["-i", PIP_CN] if cn else [])]
    items = [Item("Python", True, f"{platform.python_version()}（{sys.executable}）", [])]
    core, song = missing(CORE), missing(SONG)
    items.append(Item("Python 包：看片、检查、抠图", not core, "齐了" if not core else f"缺 {'、'.join(core)}", [*pip, *core]))
    items.append(Item("Python 包：分析歌", not song, "齐了" if not song else f"缺 {'、'.join(song)}（歌已经分析好、或者不需要逐词歌词时可以先不装）", [*pip, *song], must=False))
    try:
        from ffmpeg_path import FFMPEG
        items.append(Item("ffmpeg", True, FFMPEG, []))
    except FileNotFoundError:
        how = {"Windows": ["winget", "install", "--id", "Gyan.FFmpeg", "-e", "--accept-source-agreements", "--accept-package-agreements"], "Darwin": ["brew", "install", "ffmpeg"]}.get(platform.system(), [])
        items.append(Item("ffmpeg", False, "编码、读视频要用" + ("" if how else "：用系统的包管理器装，如 sudo apt install ffmpeg"), how))
    bun = next((b for b in [_bun()] if b != "bun" or shutil.which("bun")), None)
    got = version([bun, "--version"]) if bun else ""
    items.append(Item("bun", bool(got), got or "跑渲染器要用" + ("" if shutil.which("npm") else "：没有 npm，按 https://bun.sh 的说明装"), ["npm", "install", "-g", "bun", *(["--registry", NPM_CN] if cn else [])] if shutil.which("npm") else []))
    b = browser()
    items.append(Item("Edge 或 Chrome", bool(b), b or "渲染画面要用：装 Microsoft Edge 或 Google Chrome", []))
    if app is not None:
        done = (app / "node_modules").is_dir()
        items.append(Item("渲染器的依赖", done, "齐了" if done else f"还没装（{app}）", [bun or "bun", "install"]))
    gpu = version(["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader"])
    items.append(Item("显卡", bool(gpu), gpu or "没查到 NVIDIA 显卡：用别的显卡也能渲，慢一些；分析歌会用 CPU", [], must=False))
    return items


def _bun() -> str:
    try:
        from ffmpeg_path import find_bun
        return find_bun()
    except FileNotFoundError:                 # 没有 ffmpeg 时那个模块导入不了
        return shutil.which("bun") or str(next((p for p in (Path.home() / ".bun/bin/bun.exe", Path.home() / ".bun/bin/bun") if p.exists()), "bun"))


def report(items: list[Item]) -> bool:
    """打印结果，返回能不能开工。"""
    for i in items:
        print(f"  {'有' if i.ok else '缺' if i.must else '可选'}  {i.name}：{i.note}")
        if not i.ok and i.fix:
            print(f"        装：{subprocess.list2cmdline(i.fix)}")
    return all(i.ok for i in items if i.must)


def run(fix: bool, cn: bool, app: Path | None) -> int:
    print("环境：")
    items = survey(cn, app)
    ready = report(items)
    todo = [i for i in items if not i.ok and i.fix and i.must]
    if fix and todo:
        for i in todo:
            print(f"\n装 {i.name} ……", flush=True)
            r = subprocess.run(i.fix, cwd=app if i.name == "渲染器的依赖" else None, env={**os.environ, **({"BUN_CONFIG_REGISTRY": NPM_CN} if cn else {})}, shell=os.name == "nt" and i.fix[0] in ("npm", "winget"))
            if r.returncode:
                print(f"{i.name} 没装上，照上面的报错处理；网络慢就加 --cn 用国内镜像")
        print("\n装完再查一遍：")
        ready = report(survey(cn, app))
    py = python_cmd()
    where = f"{py} mv.py" if app else f'{py} "{ENGINE / "mv.py"}"'
    if ready:
        print(f"\n可以开工。下一步：{where} {'next' if app else 'new <项目目录> --song <歌的路径>'}")
        return 0
    print(f"\n还缺上面标「缺」的。下一步：{where} doctor --fix（国内网络加 --cn）；装不上的照后面写的自己装")
    return 1
