"""取帧的唯一入口：颜色、帧号、帧率、中文路径都在这里处理好。别的脚本不要直接让 ffmpeg 解画面，也不要用 cv2.VideoCapture、cv2.imread。

  v = video("片.mp4")                              # 尺寸、帧率、时长、颜色矩阵……（Video）；v.index(3.337) 这一刻屏幕上是第几帧，v.time(80) 第 80 帧几秒开始
  im = frame_at("片.mp4", 120)                     # 第 120 帧（帧号从 0 数），RGB uint8 (h, w, 3)，原尺寸
  ims = frames_at("片.mp4", [3, 40, 41], (640, 360))   # 一批帧，按给的顺序
  for im in iter_frames("片.mp4", 100, 200, (320, 180), "gray"): …     # 第 100–199 帧，一帧不漏，边解边用，整片也不占内存
  a = decode("片.mp4", 12.0, 2.0, fps=30)          # 按时间取：12 秒起 2 秒，每 1/30 秒看一眼屏幕上是什么；watch(片, 时刻列表) 是边解边给的版本
  n = extract("片.mp4", 目录)                       # 存成图片；序列帧目录用 begin_sequence / finish_sequence 换新，不误删别人的图

统一之前踩过的坑：
- 颜色：高清片用 BT.709。片子没写色彩标签时 ffmpeg 按 BT.601 解，cv2.VideoCapture 连写了标签的也按 BT.601 解，红 200 会读成 183、绿 170 读成 189。
  这里按标签解；没写标签时，宽 ≥ 1280 或高 ≥ 720 按 BT.709，更小的按 BT.601（播放器也这么猜）
- 灰度：直接向 ffmpeg 要 gray，写了标签的片子和没写的亮度口径不一样，两支片比不到一起。这里都给 BT.709 亮度
- 存 JPG：JPG 固定用 BT.601，不转换的话写了 BT.709 标签的片子存出来就偏色
- 帧号：ffmpeg 的 -ss t 给的是 t 之后的第一帧，不是 t 这一刻屏幕上的那一帧。这里先换成帧号，再对准前后两帧的正中间去取
- 帧率：不重采样。24 帧的片子按 30 帧取会凭空多出停顿。decode 给了 fps 时，同一帧被看到几次就给几份，不造画面
"""
import json
import os
import shutil
import sys
import tempfile
import threading
import time
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from subprocess import DEVNULL, PIPE, Popen

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from ffmpeg_path import FFMPEG, MediaError, cli, ffmpeg, packet_times, probe, rate, stream  # noqa: E402, F401（cli 给各脚本转手用）

DIFF_W, DIFF_H = 320, 180   # 逐帧变化量的标准尺寸：320×180 灰度，各处的阈值都按这个量
SLACK = 6e-4                # 秒：时间常按三位小数抄来抄去，差这么一点算同一帧
STALL = 120                 # 秒：ffmpeg 这么久不出下一帧就当它卡死


# ---------------------------------------------------------------- 片子的信息
@dataclass(frozen=True, eq=False)
class Video:
    path: str
    width: int                          # 转正以后的（手机竖拍的片子带旋转标记）
    height: int
    fps: float
    seconds: float                      # 画面有多长
    start: float                        # 第一帧比文件开头晚多少秒：有的片子声音先开始
    count: int | None                   # 一共几帧；容器没写就是 None
    matrix: str                         # 解码用的颜色矩阵
    hdr: bool
    audio: bool
    seekable: bool                      # 能不能直接跳到某一帧（TS、AVI 跳过去会错位，只能从头解）
    stamps: np.ndarray | None = None    # 帧率不恒定（录屏、手机视频、丢过帧）时每一帧的时刻

    @property
    def end(self) -> float:
        """画面到第几秒为止。"""
        return self.start + self.seconds

    @property
    def rate30(self) -> float:
        """量运动时用的帧率：50、60 帧的片子隔一帧量，其余按自己的帧率，都落在每秒 30 帧上下，比得到一起又不用造画面。"""
        return self.fps / max(1, round(self.fps / 30))

    def index(self, t: float) -> int:
        """t 秒时屏幕上是第几帧（从 0 数；晚于片尾不截断）。"""
        if self.stamps is not None:
            return max(0, int(np.searchsorted(self.stamps, t + SLACK, "right")) - 1)
        return max(0, int((t - self.start + SLACK) * self.fps))

    def time(self, n: int) -> float:
        """第 n 帧从第几秒开始显示。"""
        if self.stamps is not None and len(self.stamps):
            k = min(max(n, 0), len(self.stamps) - 1)
            return float(self.stamps[k]) + (n - k) / self.fps
        return self.start + n / self.fps

    def span(self, t0: float | None, t1: float | None) -> tuple[int, int | None]:
        """[t0, t1) 这一段屏幕上出现过的帧：第几帧到第几帧（不含）；None 是从头、到片尾。"""
        return self.index(t0 or 0.0), None if t1 is None else self.index(t1 - 2 * SLACK) + 1

    def seek(self, n: int) -> list[str]:
        """从第 n 帧读起的 ffmpeg 输入参数：对准第 n−1、n 帧的正中间，时间戳取整差一点也错不到隔壁。"""
        return ["-ss", f"{(self.time(n - 1) + self.time(n)) / 2:.6f}"] if n > 0 and self.seekable else []

    def fit(self, w: int) -> tuple[int, int]:
        """缩到宽 w 的尺寸，比例不变，高取偶数。"""
        return w, max(2, round(self.height * w / self.width / 2) * 2)


MATRIX = {"bt709": "bt709", "smpte170m": "smpte170m", "bt470bg": "bt470", "bt2020nc": "bt2020", "bt2020c": "bt2020", "fcc": "fcc", "smpte240m": "smpte240m"}


def matrix(info: dict) -> str:
    """ffprobe 的画面信息 → 解码用的颜色矩阵（scale 滤镜的写法）。"""
    return MATRIX.get(info.get("color_space")) or ("bt709" if info["width"] >= 1280 or info["height"] >= 720 else "bt601")


def video(path) -> Video:
    """读一支片子的信息；同一个文件只读一次。"""
    p = Path(path)
    if not p.exists():
        raise MediaError(f"没有这个文件：{path}")
    st = p.stat()
    return _video(str(p.resolve()), st.st_mtime_ns, st.st_size)


@lru_cache(maxsize=64)
def _video(path: str, _mtime: int, _size: int) -> Video:
    info = probe(path)
    s, f = stream(info, "video"), info.get("format", {})
    if not s:
        raise MediaError(f"{path} 里没有画面")
    num = lambda x: float(x) if x not in (None, "N/A") else 0.0  # noqa: E731
    fps, avg = rate(s.get("r_frame_rate")), rate(s.get("avg_frame_rate"))
    fps = fps or avg or 25.0
    zero = num(f.get("start_time"))
    start = num(s.get("start_time")) - zero if s.get("start_time") not in (None, "N/A") else 0.0
    seconds = num(s.get("duration")) or max(0.0, num(f.get("duration")) - start)
    count = int(s["nb_frames"]) if str(s.get("nb_frames", "")).isdigit() else None
    stamps = None
    if avg and abs(avg - fps) * seconds >= 0.5:         # 平均帧率对不上：中间丢过帧，或者本来就不恒定
        ts = packet_times(path)
        if len(ts) > 1:
            stamps, fps, count = np.array(ts) - zero, avg, len(ts)
    turn = next((abs(int(d["rotation"])) % 180 for d in s.get("side_data_list", []) if "rotation" in d), 0)
    w, h = (s["height"], s["width"]) if turn == 90 else (s["width"], s["height"])
    return Video(path, w, h, fps, seconds, start, count, matrix(s), s.get("color_transfer") in ("smpte2084", "arib-std-b67"),
                 stream(info, "audio") is not None, any(k in f.get("format_name", "") for k in ("mp4", "matroska")), stamps)


def has_audio(path) -> bool:
    return stream(probe(path), "audio") is not None


# ---------------------------------------------------------------- 解码
def _filter(v: Video, size: tuple[int, int] | None, fmt: str) -> str:
    w, h = size or (v.width, v.height)
    scale = f"scale={w}:{h}:flags={'area' if w < v.width else 'bicubic'}+accurate_rnd+full_chroma_int:in_color_matrix={v.matrix}"
    if fmt == "gray":
        return scale + ":out_color_matrix=bt709:out_range=full,format=yuv444p,extractplanes=y"
    return f"{scale},format={fmt}"


def _watch(p: Popen, reading: list, done: threading.Event) -> None:
    while not done.wait(5):
        if reading[0] and time.monotonic() - reading[0] > STALL:
            p.kill()
            return


def iter_frames(path, first: int = 0, last: int | None = None, size: tuple[int, int] | None = None, fmt: str = "rgb24", step: int = 1, pre: str = "",
                log: list | None = None) -> Iterator[np.ndarray]:
    """第 first 帧到 last 帧（不含；省略就到片尾），一帧不漏，按顺序边解边给，uint8、可写。
    size = (宽, 高)，省略是原尺寸；fmt：rgb24、bgr24（给 cv2 用）、gray（BT.709 亮度，(h, w)）；
    step：每几帧给一帧；pre：缩放之前先过一道 ffmpeg 滤镜；
    log：给个列表，解完把 ffmpeg 说的话一行行放进去（pre 用检测滤镜、要读它的结果时）。"""
    v = video(path)
    first = max(0, first)
    if last is not None and last <= first:
        return
    w, h = size or (v.width, v.height)
    shape = (h, w) if fmt == "gray" else (h, w, 3)
    n0 = 0 if v.seekable else first
    pick = [f"select=gte(n\\,{n0})*not(mod(n-{n0}\\,{step}))"] if n0 or step > 1 else []
    cmd = [FFMPEG, "-hide_banner", "-nostats", "-v", "error" if log is None else "info", *v.seek(first), "-i", v.path, "-map", "0:v:0", "-fps_mode", "passthrough",
           *(["-frames:v", str(-(-(last - first) // step))] if last is not None else []),
           "-vf", ",".join([*pick, *([pre] if pre else []), _filter(v, size, fmt)]), "-f", "rawvideo", "-pix_fmt", fmt, "-"]
    n, reading, done = int(np.prod(shape)), [0.0], threading.Event()
    with tempfile.TemporaryFile() as err:
        p = Popen(cmd, stdin=DEVNULL, stdout=PIPE, stderr=err)
        threading.Thread(target=_watch, args=(p, reading, done), daemon=True).start()
        try:
            while True:
                buf, k = bytearray(n), 0
                reading[0] = time.monotonic()
                while k < n and (r := p.stdout.readinto(memoryview(buf)[k:])):
                    k += r
                reading[0] = 0.0
                if k < n:
                    break
                yield np.frombuffer(buf, np.uint8).reshape(shape)
            if p.wait(STALL):
                err.seek(0)
                why = err.read().decode("utf-8", "replace").strip().splitlines()
                raise MediaError(f"解不了 {path} 的画面：{why[-1] if why else 'ffmpeg 停住了或中途退出'}")
            if log is not None:
                err.seek(0)
                log += err.read().decode("utf-8", "replace").splitlines()
        finally:
            done.set()
            p.stdout.close()
            p.kill()
            p.wait()


def frames_at(path, ns: list[int], size: tuple[int, int] | None = None, fmt: str = "rgb24") -> list[np.ndarray]:
    """一批帧号各取一张，按给的顺序返回。离得近的顺着解，离得远的跳过去。"""
    want, out, i = sorted(set(ns)), {}, 0
    while i < len(want):
        j = i
        while j + 1 < len(want) and want[j + 1] - want[j] <= 48:
            j += 1
        need = set(want[i:j + 1])
        for n, im in enumerate(iter_frames(path, want[i], want[j] + 1, size, fmt), want[i]):
            if n in need:
                out[n] = im
        i = j + 1
    miss = [n for n in want if n not in out]
    if miss:
        v = video(path)
        raise MediaError(f"{Path(path).name} 没有第 {miss[0]} 帧（片长 {v.seconds:.2f} 秒，{v.fps:g} 帧每秒，最后一帧大约是第 {(v.count or round(v.seconds * v.fps)) - 1} 帧）")
    return [out[n] for n in ns]


def frame_at(path, n: int, size: tuple[int, int] | None = None, fmt: str = "rgb24") -> np.ndarray:
    """第 n 帧（从 0 数）。要的是某一秒就先 video(path).index(秒)。"""
    return frames_at(path, [n], size, fmt)[0]


def watch(path, times, size: tuple[int, int] | None = None, fmt: str = "rgb24") -> Iterator[np.ndarray]:
    """按给的时刻（秒，从小到大）一个个看屏幕上是哪一帧，边解边给；同一帧被看到几次就给几次，片尾之后停。"""
    v = video(path)
    want = [v.index(t) for t in times]
    gaps = {b - a for a, b in zip(want, want[1:])}
    step = max(1, gaps.pop()) if len(gaps) == 1 else 1      # 60 帧按 30 看：隔一帧解一帧就够
    k = 0
    for i, im in enumerate(iter_frames(path, want[0], want[-1] + 1, size, fmt, step) if want else ()):
        while k < len(want) and want[k] == want[0] + i * step:
            yield im
            k += 1


def decode(path, start: float, dur: float, fps: float | None = 30, size: tuple[int, int] = (DIFF_W, DIFF_H), gray: bool = True) -> np.ndarray:
    """按时间取 [start, start + dur)：每 1/fps 秒看一次屏幕上是哪一帧，灰度 (n, h, w) 或 RGB (n, h, w, 3)，uint8；片尾之后的不给。
    fps=None 是片子自己的每一帧。"""
    v, start = video(path), max(0.0, start)
    times = [v.time(n) for n in range(*v.span(start, start + dur))] if fps is None else [start + k / fps for k in range(max(0, round(dur * fps)))]
    out = list(watch(path, times, size, "gray" if gray else "rgb24"))
    w, h = size
    return np.stack(out) if out else np.zeros((0, h, w) if gray else (0, h, w, 3), np.uint8)


def frame_diff(frames: np.ndarray) -> np.ndarray:
    """相邻帧平均绝对差（0–255）。第 k 个值是帧 k → k+1 的变化。"""
    f = frames.astype(np.float32)
    if f.ndim == 4:
        f = f.mean(axis=3)
    return np.abs(np.diff(f, axis=0)).mean(axis=(1, 2))


def diffs(grays: Iterable[np.ndarray]) -> np.ndarray:
    """一路灰度帧里每一帧和前一帧的平均绝对差（0–255），第 0 个是 0。给 iter_frames(…, fmt="gray") 就边解边算，整片也不占内存。"""
    out, prev = [], None
    for g in grays:
        g = g.astype(np.float32)
        out.append(float(np.abs(g - prev).mean()) if prev is not None else 0.0)
        prev = g
    return np.array(out)


def decode_audio(path, start: float, dur: float, sr: int = 48000) -> np.ndarray | None:
    """[start, start + dur) 的声音，(n, 2) float32；没有音轨返回 None。"""
    if not has_audio(path):
        return None
    # 起点为 0 时不传 -ss：MP4 里的 AAC 带 1024 采样的起始延迟，靠 edit list 抵消；输入端 -ss 0 会让 ffmpeg 再扣一次，
    # 解出来的声音比播放器听到的晚开始约 23 ms（check_video 因此误报音画偏移 −22 ms）
    seek = ["-ss", f"{start:.4f}"] if start > 0 else []
    b = ffmpeg(*seek, "-t", f"{dur:.4f}", "-i", path, "-vn", "-ac", "2", "-ar", str(sr), "-f", "f32le", "-")
    return np.frombuffer(b, np.float32).reshape(-1, 2)


# ---------------------------------------------------------------- 图片和序列帧目录
def imread(path, flags: int | None = None) -> np.ndarray:
    """cv2.imread 的替身（BGR）：路径里有中文也读得了，读不了就报错，不悄悄返回 None。"""
    import cv2
    p = Path(path)
    im = cv2.imdecode(np.fromfile(str(p), np.uint8), cv2.IMREAD_COLOR if flags is None else flags) if p.is_file() and p.stat().st_size else None
    if im is None:
        raise MediaError(f"读不了图片 {path}" if p.exists() else f"没有这个文件：{path}")
    return im


def imwrite(path, img: np.ndarray, quality: int = 95) -> Path:
    """cv2.imwrite 的替身（BGR / BGRA / 灰度）：中文路径也写得了，目录没有就建。"""
    import cv2
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    ok, buf = cv2.imencode(p.suffix, img, [cv2.IMWRITE_JPEG_QUALITY, quality] if p.suffix.lower() in (".jpg", ".jpeg") else [])
    if not ok:
        raise MediaError(f"存不了 {path}")
    buf.tofile(str(p))
    return p


def extract(path, out: Path, first: int = 0, last: int | None = None, number: int = 0, fps: float | None = None, width: int | None = None, png: bool = False) -> int:
    """[first, last) 帧存成 out/00000.jpg …（从 number 编号，png=True 存带透明的 PNG），返回张数。
    fps：改成这个帧率，每个时刻取屏幕上正显示的那一帧；省略就是片子里有几帧存几帧。"""
    v = video(path)
    w, h = v.fit(width) if width else (v.width, v.height)
    rgb = "out_range=full,format=rgba" if png else "out_color_matrix=bt601:out_range=full,format=yuvj444p"   # JPG 固定是 BT.601、全范围
    vf = [f"select=gte(n\\,{first})"] if first and not v.seekable else []
    if fps:
        vf += ["setpts=PTS-STARTPTS", f"fps={fps}:round=up"]
    vf.append(f"scale={w}:{h}:flags=lanczos+accurate_rnd+full_chroma_int:in_color_matrix={v.matrix}:{rgb}")
    many = [] if last is None else ["-frames:v", str(round((last - first) * (fps or v.fps) / v.fps))]
    out.mkdir(parents=True, exist_ok=True)
    ffmpeg("-y", *v.seek(first), "-i", v.path, "-map", "0:v:0", "-fps_mode", "passthrough", *many, "-vf", ",".join(vf),
           *([] if png else ["-q:v", "2"]), "-start_number", str(number), f"%05d.{'png' if png else 'jpg'}", timeout=6 * 3600, cwd=out)
    return len(list(out.glob(f"[0-9]*.{'png' if png else 'jpg'}")))


BYPRODUCTS = ("track_*.json", "pick_*.png", "Thumbs.db", "desktop.ini", ".DS_Store")   # 跟踪工具写在帧目录里的，和系统自己放的


def begin_sequence(d: Path) -> Path:
    """准备往目录 d 写序列帧，返回先写进去的临时子目录。d 里只能有 meta.json 登记的、上一次写的帧和跟踪结果；有别的文件就报错停下，什么都不删。"""
    mine = {d / "meta.json", *_registered(d)} if (d / "meta.json").exists() else set()
    if d.exists():
        other = [p.name for p in sorted(d.iterdir()) if p not in mine and p.name != ".part" and not any(p.match(b) for b in BYPRODUCTS)]
        if other:
            raise MediaError(f"{d} 里有 {len(other)} 个不是抽帧写的文件（{'、'.join(other[:4])}{'……' if len(other) > 4 else ''}）："
                             "换个名字或目录，或者自己把它们挪走再跑。没有删任何东西")
    tmp = d / ".part"
    shutil.rmtree(tmp, ignore_errors=True)      # 上一次没写完留下的
    tmp.mkdir(parents=True)
    return tmp


def finish_sequence(d: Path, meta: dict) -> None:
    """临时子目录里的帧写全了：换掉上一次的，写 meta.json。"""
    if (d / "meta.json").exists():
        for p in _registered(d):
            p.unlink(missing_ok=True)
    for p in (d / ".part").iterdir():
        os.replace(p, d / p.name)
    (d / ".part").rmdir()
    (d / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=1), encoding="utf-8")


def _registered(d: Path) -> list[Path]:
    """meta.json 登记的帧（first–last）；不是抽帧工具写的 meta.json 就没有。"""
    try:
        m = json.loads((d / "meta.json").read_text(encoding="utf-8"))
        n, ext = m["pattern"].count("#"), m["pattern"].rsplit(".", 1)[-1]
        return [d / f"{i:0{n}d}.{ext}" for i in range(int(m["first"]), int(m["last"]) + 1)]
    except (ValueError, KeyError, TypeError, AttributeError):
        raise MediaError(f"{d / 'meta.json'} 不是抽帧工具写的：换个名字或目录。没有删任何东西") from None


# ---------------------------------------------------------------- 标字和拼图
@lru_cache(maxsize=32)
def font(px: int):
    """标注用的字体（要有中文）。读一次字体文件要几十毫秒，同一个字号留着用。"""
    from PIL import ImageFont
    for f in (Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts/msyh.ttc", Path("/System/Library/Fonts/PingFang.ttc"),
              Path("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc")):
        if f.exists():
            return ImageFont.truetype(str(f), px)
    return ImageFont.load_default(px)


def label(im, text: str, color="yellow", px: int = 0):
    """左上角标一行字（黑底），直接画在 im（PIL）上并返回它。"""
    from PIL import ImageDraw
    d = ImageDraw.Draw(im)
    f = font(px or max(12, min(22, im.width // 28)))
    x0, y0, x1, y1 = d.textbbox((5, 2), text, font=f)
    d.rectangle([0, 0, x1 + 5, y1 + 3], fill="black")
    d.text((5, 2), text, fill=color, font=f)
    return im


def sheet(tiles: list, cols: int, gap: int = 4, bg=(44, 44, 50)):
    """一样大的小图（PIL）按行排成一张。"""
    from PIL import Image
    w, h = tiles[0].size
    out = Image.new("RGB", (min(cols, len(tiles)) * (w + gap) - gap, -(-len(tiles) // cols) * (h + gap) - gap), bg)
    for i, im in enumerate(tiles):
        out.paste(im, (i % cols * (w + gap), i // cols * (h + gap)))
    return out


def pyplot():
    """不开窗口、标得了中文的 matplotlib.pyplot。"""
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    plt.rcParams["font.sans-serif"] = ["Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "SimHei", "DejaVu Sans"]
    plt.rcParams["axes.unicode_minus"] = False
    return plt
