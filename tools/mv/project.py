"""制作流程和进度：给人看的六步（flow），和按文件判断走到哪一步（next）。不靠记忆，会话断了、上下文被压缩了也接得上。"""
import hashlib
import json
from dataclasses import dataclass
from pathlib import Path

from filmkit import song as song_kit

ENGINE = Path(__file__).resolve().parents[2]
MUSIC = (".flac", ".wav", ".mp3", ".m4a", ".ogg", ".aac")
FINAL = "_正式版"          # deliver 出的文件名带这个

# 给人看的六步：名字、Agent 做什么、人会看到什么、要人做什么
STAGES = [
    ("听歌", "分析节拍、段落、鼓点和歌词", "一个网页，边放歌边标出听到的每一样声音", "给一首歌；听一遍，不对的当场点几下改好"),
    ("定方向", "问几个问题，把想法说成两三种具体的画面", "几种方向的描述或参考图", "挑一种；不想挑就说“你定”"),
    ("先做一幕", "做最能代表方向的那一段", "几张画面和几秒样片", "说哪里喜欢、哪里要改"),
    ("铺开整支", "照认可的样子把全部镜头做完", "整支样片，在审片页里看", "边看边记意见，看完一次提交；认可的段落不再动"),
    ("精修检查", "只重做要改的段落，查黑帧、闪光、音画、爆音", "正式画质的成片和检查结果", "完整看一遍"),
    ("交付", "换上原曲的声音，再查一遍", "正式版文件和署名清单", "拿去发布"),
]


@dataclass
class Step:
    stage: int               # 属于六步里的第几步，从 0 数
    name: str
    done: bool
    note: str
    todo: str                # 没做时该干什么
    cmd: str | None = None   # 对应的命令（mv.py 后面那截）


def find_song(root: Path) -> Path | None:
    d = root / "audio"
    songs = sorted((p for p in d.glob("*") if p.suffix.lower() in MUSIC), key=lambda p: (p.name == "song.wav", p.name)) if d.is_dir() else []
    return songs[0] if songs else None


def same(a: Path, b: Path) -> bool:
    return a.is_file() and b.is_file() and hashlib.md5(a.read_bytes().replace(b"\r\n", b"\n")).digest() == hashlib.md5(b.read_bytes().replace(b"\r\n", b"\n")).digest()


def films(root: Path, final: bool = False) -> list[Path]:
    """out/ 里的片子，新的在前。final：只要正式版；不然只要正式版以外的。"""
    got = [p for d in ("out", "out/draft") for p in (root / d).glob("*.mp4") if (FINAL in p.stem) == final]
    return sorted(got, key=lambda p: p.stat().st_mtime, reverse=True)


def seconds(film: Path) -> float:
    """片子多长；读不出来当 0。"""
    try:
        from ffmpeg_path import MediaError, duration
    except FileNotFoundError:                  # 还没装 ffmpeg
        return 0.0
    try:
        return duration(film)
    except MediaError:                         # 正在写、写坏了的
        return 0.0


def whole(root: Path, song_length: float) -> float:
    """整支片子该有多长：config.ts 写了起止就按它，没写就是整首歌。"""
    from project_config import video_range
    a, b = video_range(root)
    return (song_length if b is None else b) - (a or 0)


def approved(root: Path) -> tuple[int, int] | None:
    """审片页上认可了几段、一共几段；还没开始审片是 None。"""
    try:
        s = json.loads((root / "film/film.json").read_text(encoding="utf-8"))
        return sum(bool((s["picks"].get(x["id"]) or {}).get("locked")) for x in s["segments"]), len(s["segments"])
    except (OSError, ValueError, KeyError):
        return None


def filled(p: Path) -> bool:
    """TREATMENT.md 有没有写过东西（和模板不一样）。"""
    if not p.is_file():
        return False
    tpl = (ENGINE / "docs/TREATMENT模板.md").read_text(encoding="utf-8").splitlines()[1:]
    return p.read_text(encoding="utf-8").splitlines()[1:] != tpl


def steps(root: Path) -> list[Step]:
    song, audio, shots = find_song(root), root / "data/audio.json", root / "app/src/shots.ts"
    info, length = "", 0.0
    if audio.is_file():
        try:
            a = json.loads(audio.read_text(encoding="utf-8"))
            length = float(a["duration"])
            info = f"{a['bpm']:.1f} 拍/分，{length:.0f} 秒，{len(a.get('sections', []))} 段"
        except (ValueError, KeyError, TypeError):
            pass                               # 写坏了，当没分析
    drafts, finals = films(root), films(root, final=True)
    full = next((f for f in drafts if length and seconds(f) >= whole(root, length) * 0.9), None)
    checked = root / "out/qa/自检.md"
    fresh = bool(full) and checked.is_file() and checked.stat().st_mtime > full.stat().st_mtime
    look, seen, ok = root / "out/look", root / "out/check/beatcheck.mp4", approved(root)
    heard = song_kit.heard(root / "data") or (seen.is_file() and audio.is_file() and seen.stat().st_mtime > audio.stat().st_mtime)      # 在网页上确认过，或者渲过确认片
    final = bool(finals and full and finals[0].stat().st_mtime > full.stat().st_mtime)
    return [
        Step(0, "歌", song is not None, song.name if song else "", "问人要歌的文件", "song <歌的路径>"),
        Step(0, "分析歌", bool(info), info, "分析节拍、段落、鼓点、歌词", "song"),
        Step(0, "听歌确认", heard, "人听过了", "开听歌确认页，让人放着歌核对拍子、强拍和段落，不对的当场就能改", "listen"),
        Step(1, "方向", filled(root / "docs/TREATMENT.md"), "docs/TREATMENT.md", "先和人确认：做到什么水准、横屏还是竖屏、想要什么感觉、方向谁来定。一次只问一两件，答案连原话记进 docs/TREATMENT.md；人说“你定”就自己定"),
        Step(2, "镜头表", shots.is_file() and not same(shots, ENGINE / "app/src/shots.ts"), "app/src/shots.ts", "app/src/shots.ts 现在是示例片：换成这支片的镜头，先只做最能代表方向的一幕", "api shot"),
        Step(2, "看图", look.is_dir() and any(look.iterdir()), "out/look/", "看刚写的镜头对不对", "look"),
        Step(2, "一幕的样片", bool(drafts or finals), drafts[0].name if drafts else "", "把这一幕出成几秒样片给人看，人点头了再铺开", "render --draft --from 秒 --to 秒"),
        Step(3, "整支样片", full is not None, full.name if full else "", "照认可的那一幕把剩下的镜头做完，出整支样片", "render --draft"),
        Step(3, "审片", bool(ok and ok[0] == ok[1]) or fresh or final, f"{ok[0]} 段都认可了" if ok and ok[0] == ok[1] else "", f"开审片页给人看，照意见改，改到每一段都认可{f'（现在 {ok[0]} / {ok[1]} 段）' if ok else ''}", "review --note 改了什么"),
        Step(4, "自检", fresh, "out/qa/自检.md", "改完意见，出正式画质，查黑帧、闪光、音画、爆音", "render，再 mv.py check"),
        Step(5, "正式版", final, finals[0].name if finals else "", "人看过、点头了，出正式版", "deliver"),
    ]


def bar(now: int) -> str:
    """一行进度：✓ 做完，▶ 正在做，○ 还没到。now 等于 6 就是全做完了。"""
    line = "  →  ".join(f"{'✓' if i < now else '▶' if i == now else '○'} {s[0]}" for i, s in enumerate(STAGES))
    return f"{line}　（{f'第 {now + 1} 步，共 {len(STAGES)} 步' if now < len(STAGES) else '全部做完'}）"


def current(root: Path) -> tuple[list[Step], Step | None]:
    got = steps(root)
    return got, next((s for s in got if not s.done), None)


def is_project(root: Path) -> bool:
    return (root / "app/src/timeline.ts").is_file() and root != ENGINE


def flow(root: Path, py: str) -> int:
    """制作流程，直接贴给人看的 Markdown。还没建项目时就是从第一步开始。"""
    todo = current(root)[1] if is_project(root) else None
    now = todo.stage if todo else len(STAGES) if is_project(root) else 0
    print("**这支 MV 的制作流程**\n\n| | 步骤 | 我来做 | 你会看到 | 需要你 |\n|---|---|---|---|---|")
    for i, (name, mine, see, yours) in enumerate(STAGES):
        print(f"| {'✓' if i < now else '▶' if i == now else i + 1} | **{name}** | {mine} | {see} | {yours} |")
    print(f"\n进度：{bar(now)}\n\n每一步都先给你看，你点头再往下走。随时可以喊停、换方向，做过的每一版都留着。")
    print("\n----\n（给 Agent：横线以上原样贴给人，再问第一件要对方定的事。以后每走完一步，回复开头贴一行 next 打印的「进度」）")
    return 0


def run(root: Path, py: str) -> int:
    if not (root / "app/src/timeline.ts").is_file() or root == ENGINE:
        print(f'这里不是用引擎建的项目。下一步：{py} "{ENGINE / "mv.py"}" new <项目目录> --song <歌的路径>，再进那个目录')
        return 1
    got, todo = current(root)
    print(f"进度：{bar(todo.stage if todo else len(STAGES))}\n")
    for s in got:
        print(f"  {'完成' if s.done else '没做'}  {s.name}{'：' + s.note if s.done and s.note else ''}")
    if todo is None:
        print(f"\n都走过一遍了。下一步：把正式版给人看；还要改就改 app/src/shots.ts，再 {py} mv.py look")
        return 0
    name, _, see, yours = STAGES[todo.stage]
    print(f"\n下一步（{todo.name}）：{todo.todo}{'。命令：' + py + ' mv.py ' + todo.cmd if todo.cmd else ''}")
    print(f"对人说：先贴上面「进度」那一行，再说清现在在「{name}」、等会儿能看到{see}、需要对方{yours}")
    return 0
