"""拆参考片，和参考片同刻对照。在引擎或项目根目录运行；对照图默认写到 out/ref/，参考片的派生文件写到 refs/<名>/（都不进仓库、不发布）。

看懂原片：
  python tools/ref.py pull refs/参考.mp4                       # 整片解成原尺寸逐帧图 refs/参考/frames/00000.jpg …（先打印要占多少空间），一张张看
  python tools/ref.py shots refs/参考.mp4                      # 切点表 refs/参考/shots.json：每个镜头从哪到哪、怎么切过来，切过来以后亮度、清晰度、饱和度各用几帧回到平稳
  python tools/ref.py cuts refs/参考.mp4                       # 切点核对：切点前后几帧更像哪一镜，列出可能差一两帧的
  python tools/ref.py beats refs/参考.mp4 [--from 40 --to 60]   # 换镜前后每帧的读数：去色多少、黑位压多少、网点、噪点，和全片有没有成套的做法
  python tools/ref.py look refs/参考.mp4 470:476 [--box 600,200,1300,600] [--gamma 0.6] [--gain 1.5] [--chan r] [--ruler] [--pt 640,360]
      # 任意几帧排成大图：裁一块、提亮暗部、单看一个通道、画坐标刻度（刻度是原片像素，直接读位置和大小）；--pt 打印这个点每一帧的颜色
做的时候对照（我们这边 --ours 可以是视频、render.ts stills 的静帧目录、一张图；不给就让 app 现出静帧，--query / --only / --samples 传给它）：
  python tools/ref.py pair refs/参考.mp4 470:490:4 --ours out/v3.mp4 [--box …] [--diff] [--side]    # 同一刻上原片、下我们
  python tools/ref.py pair refs/参考.mp4 shots --ours out/v3.mp4        # 每个镜头取中间一帧，全片一览；cuts:40s:60s 是这段里每个切点前后各两帧
  python tools/ref.py sweep refs/参考.mp4 --ours out/v3.mp4             # 逐帧比五个数（高光颜色、清晰度、平均亮度、反差、字的亮度），差得多的按镜头列出来
  python tools/ref.py tone refs/参考.mp4 --ours out/v3.mp4 [--fit]      # 逐镜头比亮度分位和色度；--fit 求调色曲线写进 app/src/grade.json
  python tools/ref.py motion refs/参考.mp4 --ours out/v3.mp4 [--bar 1.6 | --seg 副歌:40:8] [--step 2] [--flow]    # 逐段比镜头里动了多少，出曲线图
  python tools/ref.py video refs/参考.mp4 --ours out/v3.mp4 [--from 40 --to 48] [--loops 1 --slow 0]              # 带原声的左右并排视频
  # 切点前后接不接得上：python tools/qa/seams.py out/v3.mp4 --ref refs/参考.mp4

<帧段>：470（帧号，从 0 数）、470:490（到 490 为止，含）、470:490:4（隔 4 帧）、19.6s、19.6s:20.4s（秒）、shots（每个镜头中间一帧）、
cuts（每个切点前后各两帧；这两个后面可以加 :起:止 只看一段），逗号隔开可以混写。
帧段里的帧号和秒、sweep / cuts / beats 的 --from / --to 都是原片的；motion、video 的 --from / --to / --seg 是歌曲的秒，两边从头对齐时没有区别。不是从头对齐时：--ref-start 是歌曲第 0 秒
对应原片第几秒，--ours-start 是我们那支视频的第 0 秒是歌曲第几秒（默认读 app/src/config.ts 的 VIDEO_START）。
颜色、帧号都按片子自己的来（tools/qa/frames.py）；24 帧的原片和 60 帧的成片按时刻对齐：原片这一帧出现的那一刻，我们屏幕上是什么。

sweep 列出来的先用 pair 放大看：人物、道具本来就画得不一样，只当线索，不照着数字一帧帧补。beats 是拿来看懂手法的（比如「切过来先灰两帧、
再从右边揭开颜色」），看懂了用自己的关键帧重做，不把逐帧读数烘进成片。

tone 只看分布，不预设原片更艳还是更灰。--fit 写的键是镜头起始时间（歌曲秒），要和时间线条目的起始时间对得上；时间线不是照原片切点排的，
先 bun scripts/render.ts cues，再加 --cues out/qa/cues.json，改用条目 id 当键。曲线管整幅、字也在里面，怎么只调画面见 app/src/engine/grade.ts。

想知道机位怎么动、东西在空间里什么形状：在画面里找一个形状已知的东西当尺子——等距的柱子、重复的图案、方格、一拍一个的波形，或者自己假设它
多长多宽。用 look --ruler 逐帧读出它几个点在画面上的位置，交给 tools/blender/camfit.py 把每一帧的机位一起求出来（它读的帧图就是 pull 解出来的那些；
有足够多纹理的实拍先试 tools/camtrack.py）。机位有了，同样的办法反过来用：绕着走的线、远处的物体，假设它是只有几个参数的曲线（螺旋的半径和转速），
写一个「参数 → 画面位置」的函数，拿 scipy 的 least_squares（loss='soft_l1'）照着读到的点求这几个参数，投影和读数差几像素以内就算对。
灯在闪也一样：每组灯单独渲一套底图，用 nnls 求每一帧各组灯开多大。这样得到的是能改、能插帧的机制，不是一帧帧描下来的数。
"""
import argparse
import json
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import asdict
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parent / "qa"))
import motion  # noqa: E402
import pulse as P  # noqa: E402
import shots as S  # noqa: E402
import sweep as W  # noqa: E402
import tone as T  # noqa: E402
import encode  # noqa: E402
from ffmpeg_path import find_bun  # noqa: E402
from frames import (MediaError, begin_sequence, cli, decode_audio, extract, finish_sequence, font, frames_at, imread, iter_frames, label,  # noqa: E402
                    sheet, video, watch)
from project_config import video_start  # noqa: E402

ROOT = Path.cwd()
OUT = Path("out/ref")
PICTURES = (".png", ".jpg", ".jpeg", ".webp", ".bmp")
SHEET = 1920                    # 一页对照图的宽


# ---------------------------------------------------------------- 一路画面
class Side:
    """原片或我们：视频、pull / footage 抽好的帧目录、文件名带秒数的静帧目录、单张图。取到的都是 RGB。"""

    def __init__(self, path):
        p = Path(path)
        p = p / "frames" if (p / "frames/meta.json").exists() else p
        self.path, self.film, self.meta, self.stills = p, None, None, []
        if (p / "meta.json").exists():
            self.meta = json.loads((p / "meta.json").read_text(encoding="utf-8"))
            src = Path(self.meta.get("source") or "")
            self.film = src if src.is_file() and self.meta.get("base") == 0 else None    # pull 的目录：帧号就是原片的，缺的可以从原片取
            self.size = (self.meta["width"], self.meta["height"])
        elif p.is_dir() or p.suffix.lower() in PICTURES:
            named = [(re.search(r"(-?\d+(?:\.\d+)?)$", f.stem), f) for f in (p.iterdir() if p.is_dir() else [])]
            self.stills = sorted((float(m[1]), f) for m, f in named if m and f.suffix.lower() in PICTURES) if p.is_dir() else [(None, p)]
            if not self.stills:
                raise MediaError(f"{p} 里没有文件名带秒数的静帧（render.ts stills 出的是 f_0001.20.png 这样的）")
            self.size = imread(self.stills[0][1]).shape[1::-1]
        else:
            self.film = p
            v = video(p)
            self.size = (v.width, v.height)
        self.fps = self.meta["fps"] if self.meta else video(self.film).fps if self.film else 0.0
        self.name = p.parent.name if p.name == "frames" else p.stem
        self.slack = 0.02           # 秒：静帧差多久以内算同一刻

    def index(self, t: float) -> int:
        return video(self.film).index(t) if self.film else max(0, int((t - self.meta.get("start", 0) + 6e-4) * self.fps))

    def time(self, n: int) -> float:
        return video(self.film).time(n) if self.film else self.meta.get("start", 0) + n / self.fps

    @property
    def last(self) -> int:
        """最后一帧的帧号。"""
        if self.film:
            v = video(self.film)
            return (v.count or round(v.seconds * v.fps)) - 1
        return self.meta["last"] - self.meta.get("base", self.meta["first"])

    def reach(self, zero: float) -> tuple[float, float]:
        """盖到歌曲的第几秒到第几秒；zero 是这一路的第 0 秒对应歌曲第几秒。"""
        if self.stills:
            named = [t for t, _ in self.stills if t is not None]
            return (min(named), max(named)) if named else (-np.inf, np.inf)
        return zero, zero + self.time(self.last + 1)

    def frames(self, ns: list[int], size=None) -> list[np.ndarray]:
        """第几帧（从 0 数）；size 省略是原尺寸。"""
        if not self.meta:
            return frames_at(self.film, ns, size)
        d, ext = self.meta["pattern"].count("#"), self.meta["pattern"].rsplit(".", 1)[-1]
        base = self.meta.get("base", self.meta["first"])        # 抽帧工具写的从 1 编号，pull 写的就是帧号
        files = [self.path / f"{n + base:0{d}d}.{ext}" for n in ns]
        if self.film and not all(f.exists() for f in files):    # 只解了一段：缺的从原片里取
            return frames_at(self.film, ns, size)
        return [shrink(imread(f)[..., ::-1], size) for f in files]

    def at(self, ts: list[float], size=None) -> list[np.ndarray | None]:
        """这一路自己的第几秒，屏幕上是什么；片头之前、片尾之后是 None。"""
        if not self.stills:
            on = [-1e-3 <= t < self.time(self.last + 1) for t in ts]
            ims = iter(self.frames([min(self.last, self.index(t)) for t, k in zip(ts, on) if k], size))
            return [next(ims) if k else None for k in on]
        out = []
        for t in ts:
            s, f = min(self.stills, key=lambda x: abs(x[0] - t) if x[0] is not None else 0)
            if s is not None and abs(s - t) > self.slack:
                raise MediaError(f"{self.path} 里没有 {t:.3f} 秒的静帧，最近的是 {s:g} 秒")
            out.append(shrink(imread(f)[..., ::-1], size))
        return out


def film_of(s: Side) -> Path:
    if not s.film:
        raise MediaError(f"{s.path}：这一步要连续的视频，静帧不行")
    return s.film


def shrink(im: np.ndarray, size) -> np.ndarray:
    if not size or (im.shape[1], im.shape[0]) == tuple(size):
        return np.ascontiguousarray(im)
    return cv2.resize(im, size, interpolation=cv2.INTER_AREA if size[0] < im.shape[1] else cv2.INTER_CUBIC)


def inside(size: tuple[int, int], box: tuple[int, int]) -> tuple[int, int]:
    """保持比例放进 box 里的尺寸；比例差不到 2% 就直接铺满。"""
    k = min(box[0] / size[0], box[1] / size[1])
    w, h = round(size[0] * k), round(size[1] * k)
    return tuple(box) if min(w / box[0], h / box[1]) > 0.98 else (w, h)


def pad(im: np.ndarray | None, size: tuple[int, int]) -> np.ndarray:
    """补黑边到 size，画面居中；None 就是全黑。"""
    out = np.zeros((size[1], size[0], 3), np.uint8)
    if im is None:
        return out
    h, w = im.shape[:2]
    if (w, h) == tuple(size):
        return im
    x, y = (size[0] - w) // 2, (size[1] - h) // 2
    out[y:y + h, x:x + w] = im
    return out


# ---------------------------------------------------------------- 参数
def home(film: Path, name: str | None = None) -> Path:
    """参考片派生文件放哪：refs/<名>/。片子本来就在 refs/<名>/ 里就放在它旁边。"""
    if film.is_dir():
        return film.parent if film.name == "frames" else film
    return Path("refs") / (name or (film.parent.name if film.parent.parent.name == "refs" else film.stem))


def shot_table(s: Side, a) -> list[S.Shot]:
    """已有的切点表，没有就现查一遍存下来。"""
    f = Path(a.shots) if getattr(a, "shots", None) else home(s.film if s.film and not s.meta else s.path) / "shots.json"
    if f.exists():
        return S.load(f)
    print(f"还没有切点表，先查一遍（存成 {f.as_posix()}，下次直接用）……", flush=True)
    table = S.find_shots(film_of(s))
    S.save(table, f, s.fps, str(s.film))
    return table


def pick(spec: str | None, s: Side, a) -> list[int]:
    """帧段 → 原片帧号。写法见文件开头。"""
    if not spec:
        raise MediaError("还要写看哪几帧：470、470:490:4、19.6s:20.4s、shots、cuts")
    out = []
    num = lambda x: s.index(float(x[:-1])) if x.endswith("s") else int(x)  # noqa: E731
    for part in filter(None, spec.replace(" ", "").split(",")):
        lo, *rest = part.split(":")
        try:
            if lo in ("shots", "cuts"):
                t = [x for x in shot_table(s, a) if not rest or num(rest[0]) <= x.first <= num(rest[1])]
                out += [x.middle for x in t] if lo == "shots" else [x.first + k for x in t if x.how not in ("片头", "开头") for k in (-2, -1, 0, 1)]
                continue
            first = num(lo)
            end = num(rest[0]) if rest else first
            out += range(first, end + 1, int(rest[1]) if len(rest) > 1 else 1)
        except (ValueError, IndexError):
            raise MediaError(f"看不懂帧段 {part!r}：帧号写整数（470、470:490、470:490:4），秒要带 s（19.6s、19.6s:20.4s）") from None
    out = [n for n in out if 0 <= n <= s.last]
    if not out:
        raise MediaError(f"{spec} 不在片子里：一共 0–{s.last} 帧，{s.time(s.last):.2f} 秒")
    return out


def box_of(text: str | None, size: tuple[int, int]) -> tuple[int, int, int, int]:
    if not text:
        return (0, 0, *size)
    try:
        x0, y0, x1, y1 = (int(v) for v in text.split(","))
    except ValueError:
        raise MediaError(f"--box 要写 左,上,右,下（像素），不是 {text!r}") from None
    x0, y0, x1, y1 = max(0, x0), max(0, y0), min(size[0], x1), min(size[1], y1)
    if x1 - x0 < 4 or y1 - y0 < 4:
        raise MediaError(f"--box {text} 不在 {size[0]}×{size[1]} 的画面里")
    return x0, y0, x1, y1


def our_start(a) -> float:
    return a.ours_start if a.ours_start is not None else video_start(ROOT)


def app_stills(a, ts: list[float], query: str) -> Path:
    """让 app 把这些时刻（歌曲秒）出成静帧，返回临时目录（用完由调用的人删）。有 shot.ts 就用它：常驻预览开着时一张不到一秒，没开它自己退回 stills。"""
    app = ROOT / "app"
    if not (app / "scripts/render.ts").exists():
        raise MediaError("这里没有 app：用 --ours 给一支视频、一个静帧目录或一张图")
    if min(ts) < -0.01:
        raise MediaError(f"原片的这一刻是歌曲第 {min(ts):.2f} 秒，在开头之前，app 没有画面：换一段，或者检查 --ref-start")
    q = "&".join(x for x in (a.query, query) if x)
    times = ",".join(f"{max(0.0, t) + 1e-4:.4f}" for t in ts)       # 往后挪 0.1 毫秒：正好是切点的时刻，小数一截断就成了上一个镜头
    cmd = [*(["scripts/shot.ts", times] if (app / "scripts/shot.ts").exists() else ["scripts/render.ts", "stills", "--t", times]),
           "--samples", str(a.samples), *(["--query", q] if q else []), *(["--only", a.only] if a.only else [])]
    tmp = Path(tempfile.mkdtemp(prefix="ref_"))
    try:
        r = subprocess.run([find_bun(), *cmd, "--out", str(tmp)], cwd=app, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=3600)
    except FileNotFoundError:
        tmp.rmdir()
        sh, out = OUT / "stills.sh", (OUT / "stills").as_posix()
        sh.parent.mkdir(parents=True, exist_ok=True)
        sh.write_text(f"cd app && bun {shlex.join(cmd)} --out ../{out}\n", encoding="utf-8", newline="\n")
        raise MediaError(f"这个 Python 找不到 bun。先自己跑 bash {sh.as_posix()}（要出的静帧都写在里面），再加 --ours {out}" + (" --ungraded" if "grade=off" in q else "")) from None
    if r.returncode or "SCENE ERRORS" in r.stdout + r.stderr:           # 个别场景出错时图还在（出错的那块是暗红底），接着比
        print((r.stdout + r.stderr)[-3000:], file=sys.stderr)
    if not any(tmp.iterdir()):
        tmp.rmdir()
        raise MediaError("app 没出成静帧，报错在上面")
    return tmp


@contextmanager
def our_side(a, ref: Side, ts: list[float], query: str = ""):
    """我们这一路，和它的第 0 秒是歌曲第几秒。没给 --ours 就让 app 现出 ts 这些时刻的静帧，用完删掉。"""
    tmp = None if a.ours else app_stills(a, ts, query)
    try:
        s = Side(a.ours or tmp)
        s.slack = max(s.slack, 1 / ref.fps) if ref.fps else s.slack       # 静帧落在原片同一帧里就行
        yield s, 0.0 if s.stills else our_start(a)
    finally:
        if tmp:
            shutil.rmtree(tmp, ignore_errors=True)


# ---------------------------------------------------------------- 出图
def dress(im: np.ndarray, box, k: float, cell: tuple[int, int], a) -> Image.Image:
    """裁、调亮、单看一个通道、缩放、画刻度。im 是原尺寸的 k 倍，box 按原尺寸写。"""
    x0, y0, x1, y1 = box
    im = im[round(y0 * k):round(y1 * k), round(x0 * k):round(x1 * k)]
    if a.chan:
        one = cv2.transform(im, S.LUMA) if a.chan == "l" else im[..., "rgb".index(a.chan)]
        im = np.stack([one] * 3, axis=2)
    if a.gain != 1 or a.gamma != 1:
        im = cv2.LUT(np.ascontiguousarray(im), (np.clip(np.arange(256) / 255 * a.gain, 0, 1) ** a.gamma * 255 + 0.5).astype(np.uint8))
    out = Image.fromarray(shrink(im, cell))
    if a.ruler:
        ruler(out, box)
    return out


def ruler(im: Image.Image, box) -> None:
    """每隔一段画一条细线，边上标原片的像素坐标。"""
    x0, y0, x1, y1 = box
    w = x1 - x0
    step = next(s for s, most in ((10, 160), (20, 420), (50, 900), (100, 2400), (200, 1e9)) if w <= most)
    k, d, f = im.width / w, ImageDraw.Draw(im, "RGBA"), font(max(11, min(15, im.width // 60)))
    for x in range((x0 // step + 1) * step, x1, step):
        d.line(((x - x0) * k, 0, (x - x0) * k, im.height), fill=(80, 220, 255, 80))
        d.text(((x - x0) * k + 2, im.height - f.size - 4), str(x), fill=(80, 230, 255), font=f)
    for y in range((y0 // step + 1) * step, y1, step):
        d.line((0, (y - y0) * k, im.width, (y - y0) * k), fill=(80, 220, 255, 80))
        d.text((im.width - 5 * f.size // 2, (y - y0) * k + 1), str(y), fill=(80, 230, 255), font=f)


def layout(n: int, a, size: tuple[int, int], stack: int = 1):
    """一格多宽、几列，和解码用的缩放倍数 → (裁哪块, 倍数, 格子尺寸, 列, 每页几行)。"""
    box = box_of(a.box, size)
    bw, bh = box[2] - box[0], box[3] - box[1]
    cols = a.cols or (1 if n == 1 else 2 if n <= 4 else 3 if n <= 9 else 4)
    w = a.width or min(SHEET // cols, 4 * bw)
    cell = (w, max(1, round(bh * w / bw)))
    return box, min(1.0, w / bw), cell, cols, a.rows or max(1, 2400 // (cell[1] * stack + 4))


def save(tiles: list[Image.Image], cols: int, rows: int, out: str | None, default: str) -> None:
    """排成一张或几页，打印路径。"""
    p = Path(out) if out else OUT / default
    p.parent.mkdir(parents=True, exist_ok=True)
    pages = [tiles[i:i + cols * rows] for i in range(0, len(tiles), cols * rows)]
    for i, part in enumerate(pages):
        q = p if len(pages) == 1 else p.with_stem(f"{p.stem}_{i}")
        im = sheet(part, cols)
        im.save(q, quality=91)
        print(f"{q.as_posix()}  {im.width}×{im.height}")


# ---------------------------------------------------------------- 子命令
def cmd_pull(a) -> None:
    film = Path(a.film)
    v, out = video(film), home(film, a.name) / "frames"
    first, last = v.span(a.from_, a.to)
    n = (last or v.count or round(v.seconds * v.fps)) - first
    need = n * v.width * v.height * (1.6 if a.png else 0.25)
    out.parent.mkdir(parents=True, exist_ok=True)
    free = shutil.disk_usage(out.parent).free
    print(f"{n} 帧，{v.width}×{v.height}，{v.fps:g} 帧每秒，大约要 {need / 1e9:.2g} GB（盘上还有 {free / 1e9:.0f} GB）……", flush=True)
    if need > free * 0.9:
        raise MediaError("盘上放不下：用 --from / --to 只解一段")
    if v.hdr:
        print("注意：这是 HDR 片，没有做色调映射，颜色会发灰；要量颜色就先转成 SDR")
    got = extract(film, begin_sequence(out), first, last, first, png=a.png)
    if not got:
        raise MediaError("一帧都没解出来：检查 --from / --to 是不是超出了片长")
    finish_sequence(out, {"fps": v.fps, "first": first, "last": first + got - 1, "base": 0, "start": round(v.start, 6), "width": v.width, "height": v.height,
                          "pattern": f"#####.{'png' if a.png else 'jpg'}", "duration": got / v.fps, "source": str(film)})
    print(f"{out.as_posix()}/{first:05d}.… – {first + got - 1:05d}：{got} 帧。文件名就是帧号（从 0 数），第 n 帧从 {'n' if not v.start else f'{v.start:.3f} + n'} / {v.fps:g} 秒开始")


def cmd_shots(a) -> None:
    s = Side(a.film)
    film = film_of(s)
    table = S.find_shots(film, a.from_, a.to)
    whole = a.from_ is None and a.to is None
    out = Path(a.out) if a.out else home(s.path if s.meta else film) / "shots.json" if whole else OUT / f"{film.stem}_shots.json"
    S.save(table, out, s.fps, str(film))
    print(f"{'镜头':<4}{'帧':>12}{'秒':>12}{'长':>7}  怎么切过来    刚切过来是平稳时的几倍 → 几帧回到平稳（— 没稳下来）")
    for x in table:
        back = [f"{S.NAMES[k]} ×{m['ratio']:.2f} → {'—' if m['frames'] is None else m['frames']}" for k, m in x.settle.items()]
        print(f"{x.i:>4}  {x.first:>5}–{x.last:<5}{x.start:>9.3f}{x.last - x.first + 1:>6} 帧  {x.how:<9}{'  '.join(back) or '太短'}")
    print(f"\n{len(table)} 个镜头，中位 {np.median([x.last - x.first + 1 for x in table]):.0f} 帧。{S.summary(table)}\n{out.as_posix()}（每个镜头前 24 帧的倍数也在里面）")


def cmd_look(a) -> None:
    s = Side(a.film)
    if s.stills and s.stills[0][0] is not None:
        raise MediaError("look 看视频、pull 过的目录或一张图；一批静帧直接打开就行")
    ns = [0] if s.stills else pick(a.frames, s, a)
    box, k, cell, cols, rows = layout(len(ns), a, s.size)
    size = (round(s.size[0] * k), round(s.size[1] * k))
    for p in a.pt or []:
        colour(s, ns, p)
    tiles = [dress(im, box, k, cell, a) for im in (s.at([0.0], size) if s.stills else s.frames(ns, size))]
    if not s.stills:
        tiles = [label(im, f"#{n}  {s.time(n):.3f}s") for n, im in zip(ns, tiles)]
    save(tiles, cols, rows, a.out, f"{s.name}_look.jpg")


def colour(s: Side, ns: list[int], point: str) -> None:
    """打印一个点（7×7 平均）在每一帧的颜色。"""
    try:
        x, y = (int(v) for v in point.split(","))
    except ValueError:
        raise MediaError(f"--pt 要写 x,y（像素），不是 {point!r}") from None
    if not (0 <= x < s.size[0] and 0 <= y < s.size[1]):
        raise MediaError(f"--pt {point} 不在 {s.size[0]}×{s.size[1]} 的画面里")
    for n, im in zip(ns, s.at([0.0]) if s.stills else s.frames(ns)):
        r, g, b = (round(float(v)) for v in im[max(0, y - 3):y + 4, max(0, x - 3):x + 4].reshape(-1, 3).mean(axis=0))
        print(f"  {'' if s.stills else f'#{n} '}({x}, {y})  rgb({r}, {g}, {b})  #{r:02x}{g:02x}{b:02x}")


def cmd_pair(a) -> None:
    ref = Side(a.film)
    if ref.stills:
        ns, ts, song = [0], [0.0], [0.0]                       # 两张图直接比
    else:
        ns = pick(a.frames, ref, a)
        ts = [ref.time(n) for n in ns]
        song = [t - a.ref_start for t in ts]
    parts = 3 if a.diff else 2
    box, k, cell, cols, rows = layout(len(ns), a, ref.size, 1 if a.side else parts)
    if a.side:
        cell = (cell[0] // parts, max(1, cell[1] // parts))
        k = min(1.0, cell[0] / (box[2] - box[0]))
    full = (round(ref.size[0] * k), round(ref.size[1] * k))
    tiles = []
    with our_side(a, ref, song) as (ours, zero):
        size = inside(ours.size, full)
        for i in range(0, len(ns), 24):                        # 一批一批取，全片一览也不占多少内存
            A = ref.at(ts[i:i + 24], full) if ref.stills else ref.frames(ns[i:i + 24], full)
            for n, t, x, y in zip(ns[i:], song[i:], A, ours.at([t - zero for t in song[i:i + 24]], size)):
                note, y = "（没有这一段）" if y is None else "", pad(y, full)
                row = [label(dress(x, box, k, cell, a), "原片" + ("" if ref.stills else f" #{n}  {t + a.ref_start:.3f}s")),
                       label(dress(y, box, k, cell, a), "我们" + ("" if ref.stills else f" {t:.3f}s") + note, "#7f7")]
                if a.diff:
                    d = cv2.absdiff(cv2.transform(x, S.LUMA), cv2.transform(y, S.LUMA))
                    row.append(label(dress(np.stack([cv2.convertScaleAbs(d, alpha=2)] * 3, axis=2), box, k, cell, a), "亮度差 ×2", "#fff"))
                tiles.append(sheet(row, len(row) if a.side else 1, 2))
    save(tiles, cols, rows, a.out, f"{ref.name}_pair.jpg")


def batches(it, n: int):
    """一路数据 n 个 n 个地给。"""
    part = []
    for x in it:
        part.append(x)
        if len(part) == n:
            yield part
            part = []
    if part:
        yield part


def some_frames(film: Path, ns: list[int]):
    """只要这些帧（从小到大），边解边给 (帧号, 画面)；离得近的顺着解，离得远的跳过去。"""
    need, i = set(ns), 0
    while i < len(ns):
        j = i
        while j + 1 < len(ns) and ns[j + 1] - ns[j] <= 48:
            j += 1
        yield from ((n, im) for n, im in enumerate(iter_frames(film, ns[i], ns[j] + 1), ns[i]) if n in need)
        i = j + 1


def keep_json(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(path.as_posix())


def cmd_sweep(a) -> None:
    s, zero = Side(a.film), our_start(a) + a.ref_start           # zero：我们那支视频的第 0 秒是原片第几秒
    ref, ours = film_of(s), film_of(Side(a.ours))
    vr, vo = video(ref), video(ours)
    n0 = vr.index(max(zero + vo.start, a.from_ or 0.0))
    n1 = min(s.last + 1, vr.index(min(zero + vo.end, vr.end if a.to is None else a.to) - 1e-3) + 1)
    if n1 - n0 < 2:
        raise MediaError("两边没有重叠的时间：检查 --from / --to、--ref-start、--ours-start")
    table = shot_table(s, a)
    size = inside((vr.width, vr.height), (W.LONG, W.LONG))
    size = (size[0] // 2 * 2, size[1] // 2 * 2)
    if a.box:
        k = size[0] / vr.width
        x0, y0, x1, y1 = (round(v * k) for v in box_of(a.box, s.size))
    else:
        x0, y0, x1, y1 = W.live_box(frames_at(ref, [round(n) for n in np.linspace(n0, n1 - 1, 16)], size))
    ts = [vr.time(n) for n in range(n0, n1)]
    fit = inside((vo.width, vo.height), size)
    pairs = zip(iter_frames(ref, n0, n1, size), watch(ours, [t - zero for t in ts], fit))

    def one(p):
        x, y = p[0][y0:y1, x0:x1], pad(p[1], size)[y0:y1, x0:x1]
        return W.numbers(x), W.numbers(y), W.words(x, y)

    with ThreadPoolExecutor() as pool:
        rows = [r for part in batches(pairs, 64) for r in pool.map(one, part)]
    A, B, word = np.array([r[0] for r in rows]), np.array([r[1] for r in rows]), np.array([r[2] for r in rows])
    starts = np.array([x.first for x in table])
    shot = np.maximum(0, np.searchsorted(starts, np.arange(n0, n0 + len(rows)), "right") - 1)
    print(f"比了 {len(rows)} 帧（原片 #{n0}–{n0 + len(rows) - 1}），画面范围 {x1 - x0}×{y1 - y0}（缩到 {size[0]}×{size[1]} 比）")
    count, first = Counter(), None
    for name, bad, x, y, how in W.findings(A, B, word, shot):
        print(f"== {name}：{int(bad.sum())} 帧")
        for i, j in W.runs(bad, shot):
            t = table[shot[i]]
            count[int(shot[i])] += j - i + 1
            first = first or (n0 + i, n0 + j)
            print(f"   #{n0 + i}{f'–{n0 + j}' if j > i else ''}（{ts[i]:.2f}s，第 {t.i} 个镜头第 {n0 + i - t.first + 1} 帧起）" + how.format(np.median(x[i:j + 1]), np.median(y[i:j + 1])))
    if first:
        print("差得最多的镜头：" + "，".join(f"第 {table[k].i} 个（#{table[k].first}–{table[k].last}）" for k, _ in count.most_common(5)))
        print(f"放大看：python tools/ref.py pair {Path(a.film).as_posix()} {first[0]}:{min(first[1], first[0] + 8)} --ours {Path(a.ours).as_posix()}")
    else:
        print("没有差得明显的帧")
    keep_json(Path(a.out) if a.out else OUT / f"{s.name}_sweep.json",
              {"first": n0, "fps": vr.fps, "columns": ["高光亮度", "高光彩度", "清晰度", "平均亮度", "反差"],
               "ref": A.round(3).tolist(), "ours": B.round(3).tolist(), "words": word.round(3).tolist()})


def cmd_cuts(a) -> None:
    s = Side(a.film)
    film = film_of(s)
    v, table = video(film), shot_table(s, a)
    first, last = v.span(a.from_, a.to)
    small = np.array(list(iter_frames(film, first, last, v.fit(144), "gray")))
    if not len(small):
        raise MediaError("这一段没有画面：检查 --from / --to")
    table = [x for x in table if x.last >= first and x.first < first + len(small)]
    found = W.misplaced(small, first, table)
    for p, q, shift, notes in found:
        print(f"第 {p.i} → {q.i} 个镜头，切点 #{q.first}（{q.start:.3f}s）：{'；'.join(notes)}" + (f"。切点像是在 #{q.first + shift}" if shift else ""))
    print(f"核对了 {max(0, len(table) - 1)} 个切点，{len(found)} 个可能差一两帧" + ("：用 look 切点前后几帧看一眼，要改就改 shots.json 里的 first、last" if found else ""))


def cmd_beats(a) -> None:
    s = Side(a.film)
    film = film_of(s)
    v, table = video(film), shot_table(s, a)
    lo, hi = v.span(a.from_, a.to)
    table = [x for x in table if x.last >= lo and (hi is None or x.first < hi)]
    if len(table) < 2:
        raise MediaError("这一段里没有切点")
    cuts, calm = P.around(table, a.before, a.after)
    need = sorted({n for _, _, ns in cuts for n in ns} | {n for ns in calm.values() for n in ns})
    print(f"读 {len(cuts)} 个切点前后和各镜头中段的 {len(need)} 帧（原尺寸，大约每秒 10 帧）……", flush=True)
    got = {}
    with ThreadPoolExecutor() as pool:
        for part in batches(some_frames(film, need), 24):         # 原尺寸的帧占内存，一批一批来
            got.update(zip([n for n, _ in part], pool.map(P.read, [im for _, im in part])))
    normal = {x.i: P.Normal([got[n] for n in calm[x.i]]) for x in table}
    log, rows = [], []
    for c, (p, q, ns) in enumerate(cuts):
        lines = []
        for n in ns:
            r = normal[(q if n >= q.first else p).i].compare(n, got[n])
            rows.append((c, n - q.first, r))
            log.append({"cut": q.first, **asdict(r)})
            what = P.odd(r)
            if what or a.all:
                lines.append(f"   {n - q.first:+4d}  #{n}  " + ("，".join(what) or "和平时一样"))
        if lines:
            print(f"切点 #{q.first}（{q.start:.3f}s，第 {p.i} → {q.i} 个镜头，{q.how}）\n" + "\n".join(lines))
    print(f"\n{len(cuts)} 个切点：{P.summary(rows, len(cuts))}")
    keep_json(Path(a.out) if a.out else OUT / f"{s.name}_beats.json", log)


def cmd_motion(a) -> None:
    ref, ours, zero = film_of(Side(a.film)), film_of(Side(a.ours)), our_start(a)
    if a.seg:
        try:
            segs = [(n, float(b), float(b) + float(d)) for n, b, d in (x.rsplit(":", 2) for x in a.seg)]
        except ValueError:
            raise MediaError("--seg 要写 名字:起:长（秒），例如 副歌:40:8") from None
        t0, t1 = min(x[1] for x in segs), max(x[2] for x in segs)
    else:
        t0 = zero if a.from_ is None else a.from_
        t1 = a.to if a.to is not None else min(video(ours).end + zero, video(ref).end - a.ref_start)
        ks = range(int(t0 / a.bar + 1e-6), int(np.ceil(t1 / a.bar - 1e-6)))
        segs = [(f"{k + 1:02d}", max(t0, k * a.bar), min(t1, (k + 1) * a.bar)) for k in ks]
    motion.compare(ref, ours, a.ref_start, zero, t0, t1, segs, max(1, a.step), a.cut, a.flow, Path(a.out) if a.out else OUT / f"{ref.stem}_motion.png")


def cmd_video(a) -> None:
    ref, ours, zero = film_of(Side(a.film)), film_of(Side(a.ours)), our_start(a)
    vr, vo = video(ref), video(ours)
    fps = a.fps or vr.fps
    n0 = vr.index((zero if a.from_ is None else a.from_) + a.ref_start)     # 退到原片的帧边界：两边每一帧都是同一个时刻
    t0 = vr.time(n0) - a.ref_start
    t1 = min(x for x in (a.to, vo.end + zero, vr.end - a.ref_start) if x is not None)
    ts = t0 + np.arange(int((t1 - t0) * fps + 1e-3)) / fps
    if len(ts) < 2:
        raise MediaError("两边没有重叠的时间：检查 --from / --to、--ref-start、--ours-start")
    h = min(1080, round(a.width * vr.height / vr.width))
    size = (round(h * vr.width / vr.height / 2) * 2, h // 2 * 2)
    fit = inside((vo.width, vo.height), size)

    def frames():
        for t, x, y in zip(ts, watch(ref, ts + a.ref_start, size), watch(ours, ts - zero, fit)):
            left = label(Image.fromarray(x), f"原片 #{vr.index(t + a.ref_start)}  {t + a.ref_start:.3f}s")
            yield np.hstack([left, label(Image.fromarray(pad(y, size)), f"我们 {t:.3f}s", "#7f7")])

    src = {"ref": (ref, ts[0] + a.ref_start), "ours": (ours, ts[0] - zero)}.get(a.sound)
    snd = decode_audio(src[0], max(0.0, src[1]), len(ts) / fps) if src else None
    out = Path(a.out) if a.out else OUT / f"{ref.stem}_video.mp4"
    with encode.writer(out, (size[0] * 2, size[1]), fps, sound=fill(snd, round(len(ts) / fps * 48000), a.loops, a.slow)) as put:
        for _ in range(a.loops):
            for im in frames():
                put(im)
        for im in frames() if a.slow > 1 else ():
            for _ in range(round(a.slow)):
                put(im)
    print(f"{out.as_posix()}：{ts[0]:.2f}–{ts[-1]:.2f} 秒，{fps:g} 帧每秒，原速 {a.loops} 遍" + (f" + 慢放 {a.slow:g} 倍 1 遍（没有声音）" if a.slow > 1 else ""))


def fill(snd: np.ndarray | None, n: int, loops: int, slow: float) -> np.ndarray | None:
    """每一遍的声音正好 n 个采样，慢放那一遍是静音。"""
    if snd is None:
        return None
    one = np.zeros((n, 2), np.float32)
    one[:min(n, len(snd))] = snd[:n]
    return np.concatenate([one] * loops + ([np.zeros((n * round(slow), 2), np.float32)] if slow > 1 else []))


def tone_spans(a, ref: Side) -> list[tuple[str, int, int, int]]:
    """[(grade.json 的键, 原片第一帧, 最后一帧, 开头几帧不取)]：按时间线条目（--cues），或者按原片切点。"""
    if not a.cues:
        return [(f"{x.start - a.ref_start:.3f}", x.first, x.last, max([x.settle[k]["frames"] or 0 for k in x.settle] or [0]))
                for x in shot_table(ref, a) if x.start - a.ref_start > -0.002]
    cues = [c for c in json.loads(Path(a.cues).read_text(encoding="utf-8"))["cues"] if c["name"].startswith("cut")]
    heads = [("0.000", 0.0)] * (not cues or cues[0]["t"] > 0.002) + [(c["scene"], c["t"]) for c in cues]
    out = []
    for (key, t0), t1 in zip(heads, [t for _, t in heads[1:]] + [ref.time(ref.last + 1) - a.ref_start]):
        n0, n1 = ref.index(t0 + a.ref_start), min(ref.last, ref.index(t1 + a.ref_start - 2e-3))
        if t0 + a.ref_start > -0.002 and n1 >= n0 and n0 <= ref.last:
            out.append((key, n0, n1, 8))
    return out


def middle_frames(n0: int, n1: int, lead: int, n: int, have: list[int] | None = None) -> list[int]:
    """镜头中段均匀取 n 帧：避开刚切过来的闪，和快切走时的溶解。have：只能从这些帧里挑（我们这边是现成的静帧）。"""
    size = n1 - n0 + 1
    lo = n0 + min(lead, int(size * 0.35))
    hi = max(lo, n1 - int(size * 0.1))
    if have is None:
        return sorted({round(x) for x in np.linspace(lo, hi, n)})
    have = [x for x in have if lo <= x <= hi]
    return sorted({have[round(i)] for i in np.linspace(0, len(have) - 1, n)}) if have else []


def cmd_tone(a) -> None:
    ref, dst = Side(a.film), Path(a.out or "app/src/grade.json")
    if a.fit and not a.out and not (ROOT / "app/src").is_dir():
        raise MediaError("这里没有 app/src：用 -o 指定 grade.json 写到哪")
    spans, old = tone_spans(a, ref), T.read_grades(dst) if a.fit else {}
    if a.keys:
        spans = [x for x in spans if x[0] in a.keys.split(",")]
    have, lo, hi = None, -np.inf, np.inf
    if a.ours:                                                  # 只比我们这边盖到的镜头
        s = Side(a.ours)
        lo, hi = s.reach(our_start(a))
        have = sorted({ref.index(t + a.ref_start) for t, _ in s.stills}) if s.stills and s.stills[0][0] is not None else None
    plan = [(k, [n for n in middle_frames(n0, n1, lead, a.n, have) if lo - 1e-3 <= ref.time(n) - a.ref_start <= hi]) for k, n0, n1, lead in spans]
    plan = [(k, ns) for k, ns in plan if ns]
    if not plan:
        raise MediaError("没有可比的镜头：检查 --keys、--ref-start、--ours-start")
    clash = [k for k, _ in plan if k in old]
    if a.ours and clash and a.graded is None:
        raise MediaError(f"{dst} 里已经有 {len(clash)} 个镜头的曲线（{'、'.join(clash[:4])}…）。这支片子是带着它们渲的就加 --graded（在旧曲线上接着调）；"
                         "是关了调色渲的（render.ts … --query grade=off）就加 --ungraded（重新求）")
    song = sorted({ref.time(n) - a.ref_start for _, ns in plan for n in ns})
    size = inside(ref.size, (640, 640))
    rows, before, after = {}, Counter(), Counter()
    print(f"{'镜头':<12}原片 5 25 50 75 95 分位、色度     我们" + " " * 25 + ("调后" + " " * 25 if a.fit else "") + "差在哪")
    with our_side(a, ref, song, "grade=off" if a.fit and not a.graded else "") as (ours, zero), ThreadPoolExecutor(4) as pool:
        small = inside(ours.size, size)
        def pixels(shot):
            B = [pad(im, size) for im in ours.at([ref.time(n) - a.ref_start - zero for n in shot[1]], small)]
            return T.gather(list(zip(B, ref.frames(shot[1], size))), a.text)

        for (key, ns), (x, y) in zip(plan, pool.map(pixels, plan)):
            if len(x) < 500:
                print(f"{key:<12}几乎全黑，跳过")
                continue
            so, sr = T.stats(x), T.stats(y)
            why = T.verdict(so, sr)
            before.update(filter(None, why.split("、")))
            rows[key] = {"frames": ns, "ref": nums(sr), "ours": nums(so)}
            line = f"{key:<12}{cells(sr)}   {cells(so, sr)}   "
            if a.fit:
                c = T.fit(x, y, a.color)
                done = T.stats(T.apply(x, c))
                left = T.verdict(done, sr)
                after.update(filter(None, left.split("、")))
                rows[key]["fitted"] = nums(done)
                full = T.chain(old[key]["curve"], c) if a.graded and key in old else c
                old[key] = {**old.get(key, {}), "curve": np.round(full, 4).tolist()}
                line += f"{cells(done, sr)}   "
                why = (why or "对得上") + (f" → 还剩 {left}" if left else "")
            print(line + (why or "对得上"))
    done = [r for r in rows.values() if not T.off(np.array(r.get("fitted", r["ours"]), float), np.array(r["ref"], float)).any()]
    print(f"\n{len(rows)} 个镜头，{'调后 ' if a.fit else ''}{len(done)} 个对得上（每个分位差在 10% 或 {T.NEAR} 级以内）。" + "，".join(f"{k} {n} 个" for k, n in (after if a.fit else before).most_common()))
    log = OUT / "tone.json"
    log.parent.mkdir(parents=True, exist_ok=True)
    log.write_text(json.dumps(rows, ensure_ascii=False, indent=1), encoding="utf-8")
    if a.fit:
        T.write_grades(dst, old)
        if after:
            print("还剩明暗对不上的，多半是内容不一样（少了亮的东西、底色不同），曲线补不回来。"
                  + ("颜色只在暗部跟，主体颜色一样的镜头可以加 --color 1 --keys 这几个镜头 --ungraded 重求。" if a.color < 1 else ""))
        print(f"写好 {dst.as_posix()}（{len(old)} 个镜头）。键要和时间线条目的起始时间（差 2 毫秒以内）或 id 对得上；开着泛光时套上会有出入，再渲一遍加 --graded 复查")


def nums(x: np.ndarray) -> list[float]:
    return [round(float(v), 1) for v in x]


def cells(x: np.ndarray, ref: np.ndarray | None = None) -> str:
    """六个数，对不上的后面标 *。"""
    bad = T.off(x, ref) if ref is not None else np.zeros(6, bool)
    return "".join(f"{v:4.0f}{'*' if b else ' '}" for v, b in zip(x, bad))


# ---------------------------------------------------------------- 命令行
def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sp = ap.add_subparsers(dest="cmd", required=True, metavar="pull | shots | cuts | beats | look | pair | sweep | tone | motion | video")

    def add(name: str, fn, text: str, *, ours: bool | None = None, span: str = "", sheet_: bool = False):
        p = sp.add_parser(name, help=text, description=text)
        p.set_defaults(fn=fn)
        p.add_argument("film", help="原片：视频，或 pull 过的 refs/<名>")
        if ours is not None:
            p.add_argument("--ours", required=ours, help="我们：视频" + ("" if ours else "、静帧目录、一张图；不给就让 app 现出静帧"))
            p.add_argument("--ref-start", type=float, default=0.0, help="歌曲第 0 秒对应原片第几秒")
            p.add_argument("--ours-start", type=float, help="我们那支视频的第 0 秒是歌曲第几秒（默认 config.ts 的 VIDEO_START）")
        if ours is False:
            p.add_argument("--query", help="传给 app 的网址参数，如 swap=…")
            p.add_argument("--only", help="app 只画这些条目")
            p.add_argument("--samples", type=int, default=4, help="app 每帧采几次（运动模糊）")
        if span:
            p.add_argument("--from", dest="from_", type=float, help=f"从{span}第几秒")
            p.add_argument("--to", type=float, help=f"到{span}第几秒")
        if sheet_:
            p.add_argument("--box", help="只看这一块：左,上,右,下（原片像素）")
            p.add_argument("--gain", type=float, default=1.0, help="整体乘几倍")
            p.add_argument("--gamma", type=float, default=1.0, help="小于 1 提亮暗部，如 0.6")
            p.add_argument("--chan", choices=["r", "g", "b", "l"], help="单看红、绿、蓝通道或亮度")
            p.add_argument("--ruler", action="store_true", help="画坐标刻度")
            p.add_argument("--cols", type=int, help="一行几格")
            p.add_argument("--rows", type=int, help="一页几行")
            p.add_argument("--width", type=int, help=f"一格多宽（默认一页 {SHEET} 宽平分）")
            p.add_argument("--shots", help="帧段写 shots 时用哪份切点表")
        p.add_argument("-o", "--out", help="写到哪")
        return p

    p = add("pull", cmd_pull, "整片（或一段）解成原尺寸逐帧图", span="原片")
    p.add_argument("--name", help="refs/ 下的目录名，默认用文件名")
    p.add_argument("--png", action="store_true", help="存 PNG（无损，大六倍左右）")
    add("shots", cmd_shots, "切点表，和每个切点之后画面几帧稳下来", span="原片")
    p = add("cuts", cmd_cuts, "切点核对：切点前后几帧更像哪一镜", span="原片")
    p.add_argument("--shots", help="切点表（默认 refs/<名>/shots.json，没有就现查）")
    p = add("beats", cmd_beats, "换镜前后每帧的读数：去色、压黑、偏色、网点、噪点", span="原片")
    p.add_argument("--shots", help="切点表（默认 refs/<名>/shots.json，没有就现查）")
    p.add_argument("--before", type=int, default=8, help="切点前看几帧")
    p.add_argument("--after", type=int, default=14, help="切点后看几帧")
    p.add_argument("--all", action="store_true", help="没变化的帧也列出来")
    p = add("look", cmd_look, "几帧排成大图：裁、提亮、单通道、刻度", sheet_=True)
    p.add_argument("frames", nargs="?", help="帧段：470、470:490:4、19.6s:20.4s、shots、cuts:40s:60s；给一张图时不用写")
    p.add_argument("--pt", action="append", help="打印这个点（x,y，原片像素）每一帧的颜色，可重复")
    p = add("pair", cmd_pair, "同一刻的原片和我们并排", ours=False, sheet_=True)
    p.add_argument("frames", nargs="?", help="帧段（原片的）；原片给一张图时不用写")
    p.add_argument("--side", action="store_true", help="左右放（默认上下）")
    p.add_argument("--diff", action="store_true", help="再加一格亮度差")
    p = add("sweep", cmd_sweep, "逐帧比五个数，差得多的按镜头列出来", ours=True, span="原片")
    p.add_argument("--shots", help="切点表（默认 refs/<名>/shots.json，没有就现查）")
    p.add_argument("--box", help="只比这一块：左,上,右,下（原片像素）；默认自动去掉黑边")
    p = add("tone", cmd_tone, "逐镜头比亮度分位和色度，--fit 求调色曲线", ours=False)
    p.add_argument("--shots", help="切点表（默认 refs/<名>/shots.json，没有就现查）")
    p.add_argument("--cues", help="按时间线条目比：render.ts cues 导出的 out/qa/cues.json")
    p.add_argument("--keys", help="只算这几个镜头（表里第一列，逗号隔开）")
    p.add_argument("--n", type=int, default=5, help="每个镜头取几帧")
    p.add_argument("--text", action="store_true", help="细小的亮字也算进去（默认不算）")
    p.add_argument("--fit", action="store_true", help="求曲线写进 grade.json（-o 换地方），别的镜头原样留着")
    p.add_argument("--color", type=float, default=0.25, help="颜色跟多少：0 只对明暗，1 完全照原片（两边内容一样时用），默认 0.25 只在暗部跟")
    g = p.add_mutually_exclusive_group()
    g.add_argument("--graded", action="store_true", default=None, help="--ours 是带着现有 grade.json 渲的：在旧曲线上接着调")
    g.add_argument("--ungraded", dest="graded", action="store_false", help="--ours 是关了调色渲的：重新求")
    p = add("motion", cmd_motion, "逐段比镜头里动了多少", ours=True, span="歌曲")
    p.add_argument("--bar", type=float, default=1.6, help="几秒一段（一小节的长度），默认 1.6")
    p.add_argument("--seg", action="append", help="自己分段：名字:起:长（歌曲秒），可重复")
    p.add_argument("--step", type=int, default=1, help="隔几次一比：两边都一拍二时用 2")
    p.add_argument("--cut", type=float, default=25.0, help="一帧变化超过它算切点，不进均值")
    p.add_argument("--flow", action="store_true", help="再量光流（动了多远）")
    p = add("video", cmd_video, "带声音的左右并排视频", ours=True, span="歌曲")
    p.add_argument("--loops", type=int, default=3, help="原速放几遍")
    p.add_argument("--slow", type=float, default=4, help="最后再慢放几倍一遍（0 不要）")
    p.add_argument("--fps", type=float, help="出片帧率（默认原片的，每一帧都对得上）")
    p.add_argument("--width", type=int, default=960, help="每边多宽")
    p.add_argument("--sound", choices=["ref", "ours", "none"], default="ref", help="用哪边的声音")
    a = ap.parse_args()
    a.fn(a)


if __name__ == "__main__":
    cli(main)
