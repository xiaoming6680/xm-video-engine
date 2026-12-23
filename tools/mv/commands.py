"""把 mv.py 的命令转到各个脚本。每条跑完说下一步。"""
import os
import shutil
import subprocess
import sys
from pathlib import Path

from . import api, doctor, project

ENGINE = Path(__file__).resolve().parents[2]


def find_root(start: Path) -> Path:
    """从当前目录往上找项目根目录（有 app/src/timeline.ts 的那一层）；没有就是当前目录。"""
    for d in (start, *start.parents):
        if (d / "app/src/timeline.ts").is_file():
            return d
    return start


def script(root: Path, rel: str) -> str:
    """项目里复制了一份就用项目的，没有就用引擎的。"""
    own = root / rel
    return str(own if own.is_file() else ENGINE / rel)


def sh(cmd: list, cwd: Path, **env: str) -> int:
    try:
        return subprocess.run([str(c) for c in cmd], cwd=cwd, env={**os.environ, "PYTHONUTF8": "1", **env}).returncode
    except FileNotFoundError as e:
        print(f"跑不起来：{e}。先 doctor 看看缺什么")
        return 127


def opt(args: list[str], name: str) -> str | None:
    """取出 --name 的值，从 args 里拿掉。"""
    if name not in args:
        return None
    i = args.index(name)
    if i + 1 >= len(args):
        raise SystemExit(f"{name} 后面要写值")
    v = args[i + 1]
    del args[i:i + 2]
    return v


def flag(args: list[str], name: str) -> bool:
    if name in args:
        args.remove(name)
        return True
    return False


class Mv:
    def __init__(self) -> None:
        self.root, self.py = find_root(Path.cwd()), doctor.python_command()

    def then(self, code: int, text: str) -> int:
        if code != 2:                          # 2 是没开始跑，原因和该做的上面已经说清了
            print(f"\n下一步：{text}" if code == 0 else "\n没成功：照上面的报错改；看不懂就把报错原样告诉做片的人")
        return code

    def app(self, *cmd: str) -> int:
        app = self.root / "app"
        if not (app / "scripts/render.ts").is_file():
            print("这里没有 app/：先进项目目录，或者用 new 建一个")
            return 2
        if not (self.root / "data/audio.json").is_file():
            print(f"歌还没分析（没有 data/audio.json），画面不知道拍子在哪。下一步：{self.py} mv.py song")
            return 2
        if not (app / "node_modules").is_dir() and sh([doctor._bun(), "install"], app):
            return 1
        # 脚本在 app/ 里跑；写了相对路径的 --out 按敲命令的地方算，不然片子会跑进 app/out/
        return sh([doctor._bun(), *(str(Path(c).resolve()) if i and cmd[i - 1] == "--out" else c for i, c in enumerate(cmd))], app)

    # ---- 命令
    def doctor(self, a: list[str]) -> int:
        app = self.root / "app"
        return doctor.run(flag(a, "--fix"), flag(a, "--cn"), app if (app / "package.json").is_file() and self.root != ENGINE else None)

    def new(self, a: list[str]) -> int:
        song = opt(a, "--song")
        if song and not Path(song).is_file():
            print(f"没有这个文件：{song}")
            return 2
        if not a or a[0].startswith("-"):
            print("写上项目放哪：new <目录> [--song 歌.flac] [--vertical]")
            return 2
        dst = Path(a[0]).resolve()
        code = sh([sys.executable, ENGINE / "tools/new_project.py", dst, "app", *a[1:]], Path.cwd())
        if code:
            return code
        if song:
            shutil.copy2(song, dst / "audio" / Path(song).name)
        code = sh([doctor._bun(), "install"], dst / "app")
        return self.then(code, f"cd 进 {dst}，先完整读那里的 AGENTS.md，再 {self.py} mv.py next")

    def flow(self, a: list[str]) -> int:
        return project.flow(self.root, self.py)

    def next(self, a: list[str]) -> int:
        return project.run(self.root, self.py)

    def song(self, a: list[str]) -> int:
        src = Path(a.pop(0)).resolve() if a and not a[0].startswith("-") else project.find_song(self.root)
        if not src or not src.is_file():
            print("没找到歌：放进 audio/，或者 song <歌的路径>")
            return 2
        if lack := doctor.missing(doctor.SONG):
            print(f"分析歌还缺这些 Python 包：{'、'.join(lack)}。装：\n  {subprocess.list2cmdline([sys.executable, '-m', 'pip', 'install', *lack])}\n（国内网络加 -i {doctor.PIP_CN}；有 NVIDIA 显卡先按 requirements.txt 里的说明装 CUDA 版 torch，快很多）")
            return 1
        return self.then(sh([sys.executable, script(self.root, "analysis/run.py"), src, *a], self.root), f"{self.py} mv.py listen 开听歌确认页，把链接给人，让人放着歌核对一遍")

    def listen(self, a: list[str]) -> int:
        """听歌确认页，等人点了确认才结束。--film 渲成视频：人不在这台电脑前，发过去听；拍子、段落一支，有歌词再加一支。"""
        if not flag(a, "--film"):
            return self._ask("listen", a, f"{self.py} mv.py next")
        code = self.app("scripts/render.ts", "beatcheck", *a)
        if code == 0 and (self.root / "data/lyrics.json").is_file():
            code = sh([sys.executable, script(self.root, "tools/lyric_check.py")], self.root)
        return self.then(code, f"把 out/check/ 里的片子给人，带声音听：数字是不是踩在强拍上、段落对不对、字是不是唱到才亮。不对就照 {self.py} mv.py api tempo_map 改了重跑 song；对了就 {self.py} mv.py next")

    def serve(self, a: list[str]) -> int:
        print("预览开着不会自己结束，放后台跑；关掉用 cd app 后 bun scripts/shot.ts --stop", flush=True)
        return self.app("scripts/render.ts", "serve", *a)

    def look(self, a: list[str]) -> int:
        if a and ":" in a[0]:
            t0, t1 = a.pop(0).split(":")[:2]
            a = ["--from", t0, "--to", t1, *a]
        return self.then(self.app("scripts/look.ts", *a), "图在上面写的路径里，打开看；看不了图就照文字结论改。改 app/src/shots.ts，再 look 一次；满意了 render --draft")

    def render(self, a: list[str]) -> int:
        draft = flag(a, "--draft")
        extra = ["--samples", "4", "--preset", "veryfast"] if draft else ["--samples", "auto", "--max-samples", "36"]
        extra = extra if "--samples" not in a else []
        code = self.app("scripts/render-par.ts", *extra, *a)
        return self.then(code, f"{self.py} mv.py review --note 改了什么，把链接给人审片" if draft else f"{self.py} mv.py check；没问题就 review 给人看，已经都认可了就 deliver")

    def _film(self, a: list[str]) -> Path | None:
        if a and not a[0].startswith("-"):
            return Path(a.pop(0)).resolve()
        got = project.films(self.root)
        return got[0] if got else None

    def check(self, a: list[str]) -> int:
        film = self._film(a)
        if not film:
            print(f"out/ 里还没有片子：先 {self.py} mv.py render")
            return 2
        code = sh([sys.executable, script(self.root, "tools/qa/selfcheck.py"), film, *a], self.root)
        print(f"\n下一步：读 out/qa/自检.md，{'技术问题先修好；' if code else '没有技术问题；'}画面口味上的改动先问人。都好了就 {self.py} mv.py deliver")
        return code

    def deliver(self, a: list[str]) -> int:
        film, song = self._film(a), project.find_song(self.root)
        if not film or not song:
            print("还没有片子，先 render" if not film else "audio/ 里没有歌，换不了音轨")
            return 2
        out = Path(opt(a, "--out") or film.with_name(f"{film.stem}{project.FINAL}.mp4"))
        from project_config import video_start
        code = sh([sys.executable, script(self.root, "tools/master_audio.py"), film, song, "-o", out, "--start", f"{video_start(self.root):g}", *a], self.root)
        if code:
            return self.then(code, "")
        code = sh([sys.executable, script(self.root, "tools/qa/check_video.py"), out, "--song", song, "--start", f"{video_start(self.root):g}"], self.root)
        return self.then(code, f"正式版在 {out}。封面、标题、发布文案按做片的人的要求来，CREDITS 写清用到的引擎、字体、素材和模型")

    def gen(self, a: list[str]) -> int:
        code = sh([sys.executable, script(self.root, "tools/gen.py"), *a], self.root, MV_GEN=f"{self.py} mv.py gen")
        if code == 0 and not any(x.startswith("--") and x not in ("--file", "--provider", "--jobs") for x in a):
            print(f"\n下一步：把图写进镜头表（{self.py} mv.py api actor 看立绘怎么放），再 look")
        return code

    def _ask(self, what: str, a: list[str], after: str) -> int:
        """开一个页面给人，等人在页面上点完。人还没点完（只开页面、等满了）不算没成功。"""
        shown = "--no-wait" in a
        code = sh([sys.executable, script(self.root, "tools/film.py"), what, *a], self.root)
        if code == 0 and shown:
            print(f"\n下一步：等对方在对话里说看完了，再敲 {self.py} mv.py {'film feedback 读意见' if what == 'review' else 'next'}")
        return code if shown or code == 3 else self.then(code, after)

    def review(self, a: list[str]) -> int:
        return self._ask("review", a, f"照意见改，只动点到的地方；没有要改的就 {self.py} mv.py next")

    def film(self, a: list[str]) -> int:
        return sh([sys.executable, script(self.root, "tools/film.py"), *(a or ["status"])], self.root)

    def api(self, a: list[str]) -> int:
        return api.run(self.root, a[0] if a else None, self.py)


ALIAS = {"status": "next", "plan": "flow", "steps": "flow", "init": "new", "analyze": "song", "preview": "serve", "beatcheck": "listen", "feedback": "review", "export": "render", "help": "api"}


def run(argv: list[str], usage: str) -> int:
    m = Mv()
    usage = usage.replace("python mv.py", f"{m.py} mv.py")
    if not argv or argv[0] in ("-h", "--help"):
        print(usage)
        return 0
    name = ALIAS.get(argv[0], argv[0])
    f = getattr(m, name, None) if name in COMMANDS else None
    if not f:
        print(f"没有「{argv[0]}」这条命令。有：{'、'.join(COMMANDS)}\n下一步：{m.py} mv.py next")
        return 2
    if any(x in ("-h", "--help") for x in argv[1:]) and name in ("doctor", "new", "flow", "next", "deliver", "api"):
        print(usage)
        return 0
    return f(argv[1:])


COMMANDS = ("doctor", "new", "flow", "next", "song", "listen", "serve", "look", "render", "review", "check", "deliver", "gen", "film", "api")
