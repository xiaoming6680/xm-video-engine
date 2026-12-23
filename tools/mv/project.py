"""项目走到哪一步：看文件判断，不靠记忆，会话断了、上下文被压缩了也接得上。"""
import hashlib
import json
from dataclasses import dataclass
from pathlib import Path

ENGINE = Path(__file__).resolve().parents[2]
MUSIC = (".flac", ".wav", ".mp3", ".m4a", ".ogg", ".aac")


@dataclass
class Step:
    name: str
    done: bool
    note: str
    todo: str                # 没做时该干什么
    cmd: str | None = None   # 对应的命令（mv.py 后面那截）
    ask: bool = False        # 要问做片的人


def find_song(root: Path) -> Path | None:
    d = root / "audio"
    songs = sorted((p for p in d.glob("*") if p.suffix.lower() in MUSIC), key=lambda p: (p.name == "song.wav", p.name)) if d.is_dir() else []
    return songs[0] if songs else None


def same(a: Path, b: Path) -> bool:
    return a.is_file() and b.is_file() and hashlib.md5(a.read_bytes().replace(b"\r\n", b"\n")).digest() == hashlib.md5(b.read_bytes().replace(b"\r\n", b"\n")).digest()


def films(root: Path) -> list[Path]:
    return sorted((p for p in (root / "out").glob("*.mp4")), key=lambda p: p.stat().st_mtime, reverse=True) if (root / "out").is_dir() else []


def filled(p: Path) -> bool:
    """TREATMENT.md 有没有写过东西（和模板不一样）。"""
    if not p.is_file():
        return False
    tpl = (ENGINE / "docs/TREATMENT模板.md").read_text(encoding="utf-8").splitlines()[1:]
    return p.read_text(encoding="utf-8").splitlines()[1:] != tpl


def steps(root: Path) -> list[Step]:
    song, audio, shots, film = find_song(root), root / "data/audio.json", root / "app/src/shots.ts", films(root)
    info = ""
    if audio.is_file():
        try:
            a = json.loads(audio.read_text(encoding="utf-8"))
            info = f"{a['bpm']:.1f} 拍/分，{a['duration']:.0f} 秒，{len(a.get('sections', []))} 段"
        except (ValueError, KeyError, TypeError):
            info = "data/audio.json 读不懂，重跑 song"
    checked = root / "out/qa/自检.md"
    fresh = bool(film) and checked.is_file() and checked.stat().st_mtime > film[0].stat().st_mtime
    return [
        Step("歌", song is not None, song.name if song else "", "问做片的人要歌的文件，放进 audio/", "song <歌的路径>", ask=song is None),
        Step("分析歌", audio.is_file() and "读不懂" not in info, info, "分析节拍、段落、鼓点、歌词", "song"),
        Step("方向", filled(root / "docs/TREATMENT.md"), "写在 docs/TREATMENT.md", "先和做片的人确认：做到什么水准、横屏还是竖屏、想要什么感觉、方向谁来定。一次只问一两件，答案连原话记进 docs/TREATMENT.md；他说「你定」就自己定", None, ask=True),
        Step("镜头表", shots.is_file() and not same(shots, ENGINE / "app/src/shots.ts"), "app/src/shots.ts", "app/src/shots.ts 现在是示例片：换成这支片的镜头，先做最能代表方向的一幕，给人看过再铺开", "api shot"),
        Step("看图", (root / "out/look").is_dir() and any((root / "out/look").iterdir()), "out/look/", "看刚写的镜头对不对", "look"),
        Step("出片", bool(film), film[0].name if film else "", "出一版给人看", "render --draft"),
        Step("自检", fresh, "out/qa/自检.md", "查黑帧、闪光、音画、爆音", "check"),
    ]


def run(root: Path, py: str) -> int:
    if not (root / "app/src/timeline.ts").is_file():
        print(f'这里不是用引擎建的项目（没有 app/）。下一步：{py} "{ENGINE / "mv.py"}" new <项目目录> --song <歌的路径>，再进那个目录')
        return 1
    todo = None
    for s in steps(root):
        print(f"  {'完成' if s.done else '没做'}  {s.name}{'：' + s.note if s.done and s.note else ''}")
        todo = todo or (None if s.done else s)
    if todo is None:
        print(f"\n都走过一遍了。下一步：给人看 out/ 里的片子；要改就改 app/src/shots.ts，再 {py} mv.py look；认可了就 {py} mv.py deliver")
        return 0
    print(f"\n下一步（{todo.name}）：{todo.todo}{'。命令：' + py + ' mv.py ' + todo.cmd if todo.cmd else ''}")
    return 0
