"""换镜前后那几帧画面怎么变：读出每一帧去了多少颜色、黑位抬到哪、多暗、有没有网点和噪点。tools/ref.py 的 beats 用它，不单独跑。

每个镜头先找它自己的正常画面，切点前后的帧都和它比，所以和画面内容无关：
  亮度   平均亮度是正常时的几倍
  去色   中间调的颜色少了百分之几，左、中、右三段各算（只有一头有颜色，就是在往一边揭开）；镜头本来就没颜色时不算
  压黑   正常画面整体减掉多少再乘回去，亮度分布最像这一帧（0–255 级）。减得多，暗部就整片变黑，只剩高光
  偏色   三个通道的强弱和正常时比（去掉整体亮度），0 是没偏
  网点   画面上有没有一格一格的亮点：强弱（对当地亮度的比例）和间隔几个像素
  噪点   一两个像素大小的颗粒有多强，减掉正常时本来就有的
"""
import sys
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from shots import LUMA, Shot  # noqa: E402

SMALL = 160                                  # 缩略图的宽
BLOCK = 120                                  # 找网点时一块几个像素：能认出间隔 4–20 像素的
Q = np.array([20, 35, 50, 62, 72, 80, 87, 92, 95.5, 98])
QW = np.array([0.4, 0.5, 0.7, 0.8, 1, 1, 1, 1, 0.9, 0.6])


@dataclass
class Frame:
    light: float                             # 平均亮度
    chroma: np.ndarray                       # 左、中、右中间调的彩度比亮度；没有中间调是 nan
    mean: np.ndarray                         # 三个通道的平均
    levels: np.ndarray                       # 亮度分位（Q）
    dots: float
    pitch: float                             # 网点间隔（像素）
    grain: float


@dataclass
class Row:
    """一帧和正常画面比。没法比的是 None。"""
    frame: int
    light: float
    grey: list[float] | None                 # 左、中、右各去了多少颜色，0–1
    crush: float
    cast: list[float] | None                 # 红、绿、蓝各偏多少（1 = 没偏）
    dots: float
    pitch: float
    grain: float


def dots_of(y: np.ndarray) -> tuple[float, float]:
    """网点的强弱和间隔：一块块把行、列各自平均成一条线，看有没有一个突出的周期。横竖都有才算点，只有一个方向的是线条。"""
    win = np.hanning(BLOCK)
    P = []
    for j in range(0, y.shape[0] - BLOCK + 1, BLOCK):
        for i in range(0, y.shape[1] - BLOCK + 1, BLOCK):
            q = y[j:j + BLOCK, i:i + BLOCK]
            m = float(q.mean())
            if m < 8:                                      # 太黑的块，点在不在都看不出
                continue
            P.append([np.abs(np.fft.rfft((q.mean(axis=k) - m) * win)) * 4 / BLOCK / m for k in (0, 1)])
    if len(P) < 6:
        return 0.0, 0.0
    s = np.percentile(np.array(P), 60, axis=0).min(axis=0)  # 字和轮廓只坏它自己那几块；横竖取小的
    k = np.arange(len(s))
    use = (k >= BLOCK // 20) & (k <= BLOCK // 4)
    best = int(np.argmax(np.where(use, s, 0)))
    rest = float(np.median(s[use & (np.abs(k - best) > 2)]))
    return max(0.0, float(s[best]) - rest) if s[best] > 3 * rest else 0.0, BLOCK / best


def grain_of(y: np.ndarray) -> float:
    """细颗粒：去掉大于两个像素的东西以后还剩多少，对当地亮度的比例；一块块量，取中位。"""
    fine, base = np.abs(y - cv2.GaussianBlur(y, (0, 0), 1.0)), cv2.blur(y, (31, 31)) + 4
    h, w = y.shape[0] // 40 * 40, y.shape[1] // 40 * 40
    a = (fine / base)[:h, :w].reshape(h // 40, 40, w // 40, 40)
    return float(np.median(a.mean(axis=(1, 3))))


def read(im: np.ndarray) -> Frame:
    """原尺寸的一帧 RGB → 各项读数。"""
    y = cv2.transform(im, LUMA).astype(np.float32)
    s = cv2.resize(im, (SMALL, max(2, round(SMALL * im.shape[0] / im.shape[1]))), interpolation=cv2.INTER_AREA).astype(np.float32)
    l = s @ LUMA[0]
    lo = s.min(axis=2)
    text = cv2.dilate(((lo > 150) & (cv2.blur(lo, (9, 9)) < 110)).astype(np.uint8), np.ones((3, 3), np.uint8)) > 0     # 细小的亮字不算
    mid, c = (l > 12) & (l < 190) & ~text, np.ptp(s, axis=2)
    w, third = s.shape[1], []
    for k in range(3):
        z = np.zeros_like(mid)
        z[:, k * w // 3:(k + 1) * w // 3] = True
        z &= mid
        third.append(float(c[z].sum() / l[z].sum()) if z.sum() > 40 else np.nan)
    d, p = dots_of(y)
    keep = ~text
    return Frame(float(l[keep].mean()) if keep.any() else 0.0, np.array(third), s[mid].mean(axis=0) if mid.sum() > 60 else np.zeros(3),
                 np.percentile(l[keep], Q) if keep.any() else np.zeros(len(Q)), d, p, grain_of(y))


class Normal:
    """一个镜头的正常画面：给几帧的读数，挑出够亮、颜色够足的取中位。"""

    def __init__(self, fs: list[Frame]):
        light = np.array([f.light for f in fs])
        fs = [f for f in fs if f.light > 0.6 * np.median(light)] or fs
        full = np.array([np.nanmean(f.chroma) if np.isfinite(f.chroma).any() else 0.0 for f in fs])
        good = [f for f, v in zip(fs, full) if v >= 0.6 * np.percentile(full, 75)] or fs
        mid = lambda name: np.median([getattr(f, name) for f in good], axis=0)  # noqa: E731
        self.light, self.levels, self.mean = float(mid("light")), mid("levels"), mid("mean")
        self.dots, self.grain = float(mid("dots")), float(mid("grain"))
        c = np.array([f.chroma for f in good])
        self.chroma = np.array([np.nanmedian(v) if np.isfinite(v).any() else np.nan for v in c.T])

    def crush(self, f: Frame) -> float:
        """减多少级、再乘回去，亮度分布最像这一帧。"""
        if self.light < 2 or f.light < 1 or f.light > 0.9 * self.light:
            return 0.0
        best = (np.inf, 0.0)
        for h in range(0, 181, 5):
            q = np.maximum(self.levels - h, 0)
            k = (QW * q * f.levels).sum() / max((QW * q * q).sum(), 1e-6)
            err = np.abs(k * q - f.levels) @ QW / max(f.levels @ QW, 1e-3) + 0.0004 * h
            if err < best[0] - 0.004:
                best = (err, float(h))
        return best[1]

    def compare(self, n: int, f: Frame) -> Row:
        grey = None
        if np.nanmean(np.nan_to_num(self.chroma)) > 0.08:                 # 本来就没颜色的镜头，谈不上去色
            g = 1 - f.chroma / np.maximum(self.chroma, 0.08)
            fill = np.nanmean(g) if np.isfinite(g).any() else 0.0
            grey = [float(np.clip(fill if np.isnan(v) else v, 0, 1)) for v in g]
        cast = None
        if min(f.mean.min(), self.mean.min()) > 4 and (not grey or np.mean(grey) < 0.4):
            r = (f.mean + 4) / (self.mean + 4)
            cast = [float(v) for v in r / (r @ LUMA[0])]
        return Row(n, f.light / max(self.light, 1.0), grey, self.crush(f), cast, max(0.0, f.dots - self.dots), f.pitch, max(0.0, f.grain - self.grain))


def odd(r: Row) -> list[str]:
    """这一帧有哪些读数不正常，写成给人看的字。"""
    out = []
    if not 0.85 <= r.light <= 1.18:
        out.append(f"亮度 ×{r.light:.2f}")
    if r.grey and max(r.grey) > 0.3:
        side = " / ".join(f"{v:.0%}" for v in r.grey)
        out.append(f"去色 {np.mean(r.grey):.0%}" if np.ptp(r.grey) < 0.3 else f"去色 左中右 {side}")
    if r.crush >= 15:
        out.append(f"压黑 {r.crush:.0f} 级")
    if r.cast and max(abs(np.log(np.maximum(r.cast, 1e-3)))) > 0.14:
        out.append("偏色 红{:.2f} 绿{:.2f} 蓝{:.2f}".format(*r.cast))
    if r.dots > 0.05:
        out.append(f"网点 {r.dots:.2f}（间隔 {r.pitch:.0f} 像素）")
    if r.grain > 0.03:
        out.append(f"噪点 {r.grain:.2f}")
    return out


def around(table: list[Shot], before: int, after: int, spare: int = 7) -> tuple[list[tuple[Shot, Shot, list[int]]], dict[int, list[int]]]:
    """要看哪些帧：每个切点前 before 帧、后 after 帧；和每个镜头拿来当正常画面的 spare 帧（镜头中段均匀取）。"""
    cuts = [(p, q, [*range(max(p.first, p.last - before + 1), p.last + 1), *range(q.first, min(q.last, q.first + after - 1) + 1)])
            for p, q in zip(table, table[1:])]
    calm = {}
    for s in {id(x): x for p, q, _ in cuts for x in (p, q)}.values():
        n = s.last - s.first + 1
        a, b = (s.first + round(n * 0.3), s.first + round(n * 0.85)) if n >= 8 else (s.first, s.last)
        calm[s.i] = sorted({round(x) for x in np.linspace(a, max(a, b), min(spare, max(1, b - a + 1)))})
    return cuts, calm


KINDS = {"去色": lambda r: bool(r.grey) and np.mean(r.grey) > 0.5, "压黑": lambda r: r.crush >= 15, "变暗": lambda r: r.light < 0.7,
         "变亮": lambda r: r.light > 1.3, "网点": lambda r: r.dots > 0.05, "噪点": lambda r: r.grain > 0.03}


def summary(rows: list[tuple[int, int, Row]], cuts: int) -> str:
    """全部切点里有没有成套的做法。rows：(第几个切点, 离切点几帧, 读数)，切点后第一帧是 0，前一帧是 -1。"""
    out = []
    for side, mine in (("切走前", lambda d: d < 0), ("切过来", lambda d: d >= 0)):
        for name, hit in KINDS.items():
            far: dict[int, int] = {}
            for cut, d, r in rows:
                if mine(d) and hit(r):
                    far[cut] = max(far.get(cut, 0), -d if d < 0 else d + 1)
            if len(far) >= max(2, cuts * 0.1):
                out.append(f"{side}{name} {len(far)} 个（{'提前' if side == '切走前' else ''}一般 {np.median(list(far.values())):.0f} 帧{'' if side == '切走前' else '内回来'}）")
    return "，".join(out) or "切点前后的画面和平时一样，没有成套的变化"
