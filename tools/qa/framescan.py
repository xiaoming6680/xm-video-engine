"""整片解一遍，把几样逐帧的检查一起算完（check_video.py 用）：分区亮度、黑场、孤立跳帧、整屏纯色。

  r = scan("片.mp4")
  r.luma          每帧每区（3×3）的平均线性相对亮度 (n, 9)，查闪光用
  r.black         黑场 [(起, 止)]（秒），ffmpeg 的 blackdetect
  r.jumps         孤立跳帧 [Jump]：只有这一帧和前后都不一样，前后两帧自己又很像，多半是哪一帧渲错了、少画了一层
  r.solids        整屏只有一种颜色的段 [Solid]：绿、暗红、纯黄这类多半是渲染失败，黑、白、灰常是有意的

都在 96×54 的缩略图上算，所以几个像素的小东西跳一下看不出来。有意做的单帧闪也会列出来，是不是问题看片子。
"""
import re
import sys
from dataclasses import dataclass
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from frames import iter_frames, video  # noqa: E402

REGION = ["左上", "上", "右上", "左", "中", "右", "左下", "下", "右下"]
GW, GH = 3, 3
JUMP = 14.0                 # 一个区平均差这么多级（0–255）才算跳
ALONE = 3.0                 # 比前后两帧的跳动大这么多倍才算孤立：一直在频闪、快速掠过的不算
FLAT = 6                    # 整屏最亮和最暗的地方差不到这么多级，就是纯色（留给压缩的误差）
VIVID = 40                  # 三个通道差这么多级就算有颜色
_c = np.arange(256) / 255.0
LINEAR = np.where(_c <= 0.04045, _c / 12.92, ((_c + 0.055) / 1.055) ** 2.4).astype(np.float32)
WEIGHT = np.array([0.2126, 0.7152, 0.0722], np.float32)


@dataclass
class Jump:
    frame: int
    t: float
    size: float             # 跳得最厉害的那个区平均差几级
    where: list[str]        # 哪几个区跳了


@dataclass
class Solid:
    first: int
    last: int
    t: float
    rgb: tuple[int, int, int]

    @property
    def vivid(self) -> bool:
        return max(self.rgb) - min(self.rgb) >= VIVID


@dataclass
class Scan:
    fps: float
    luma: np.ndarray
    black: list[tuple[float, float]]
    jumps: list[Jump]
    solids: list[Solid]


def regions(a: np.ndarray, gw: int = GW, gh: int = GH) -> np.ndarray:
    """(h, w) → 每区的平均 (gh × gw,)。"""
    h, w = a.shape
    return a.reshape(gh, h // gh, gw, w // gw).mean(axis=(1, 3)).ravel()


def luma_of(im: np.ndarray, gw: int = GW, gh: int = GH) -> np.ndarray:
    return regions(LINEAR[im] @ WEIGHT, gw, gh)


def spike(a: np.ndarray, b: np.ndarray, c: np.ndarray) -> np.ndarray:
    """b 比前一帧 a、后一帧 c 都多（或都少）出来多少，每区平均；a、c 自己不一样的部分扣掉。int16 的 RGB。"""
    p, q = b - a, b - c
    out = np.where((p > 0) == (q > 0), np.minimum(np.abs(p), np.abs(q)), 0) - np.abs(a - c)
    return regions(np.maximum(out, 0).max(axis=2).astype(np.float32))


def alone(s: np.ndarray, times) -> list[Jump]:
    """每帧每区的跳动 → 孤立的那几帧。times(n)：第 n 帧几秒。"""
    top = s.max(axis=1) if len(s) else np.zeros(0)
    out = []
    for n in np.flatnonzero(top >= JUMP):
        near = max(top[n - 1] if n else 0.0, top[n + 1] if n + 1 < len(top) else 0.0)
        if top[n] >= ALONE * near:
            out.append(Jump(int(n), times(int(n)), float(top[n]), [REGION[k] for k in np.flatnonzero(s[n] >= max(JUMP, 0.5 * top[n]))]))
    return out


def merge(flat: list[tuple[int, tuple[int, int, int]]], times) -> list[Solid]:
    """一帧帧的纯色 → 连着的、颜色没变的并成一段。"""
    out: list[Solid] = []
    for n, rgb in flat:
        if out and out[-1].last == n - 1 and max(abs(x - y) for x, y in zip(out[-1].rgb, rgb)) <= FLAT:
            out[-1].last = n
        else:
            out.append(Solid(n, n, times(n), rgb))
    return out


def scan(path) -> Scan:
    v, log = video(path), []
    luma, spikes, flat = [], [], []
    a = b = None                                              # 前两帧
    for n, im in enumerate(iter_frames(path, size=(32 * GW, 18 * GH), pre="blackdetect=d=0.04:pix_th=0.06", log=log)):
        luma.append(luma_of(im))
        lo, hi = im.min(axis=(0, 1)), im.max(axis=(0, 1))
        if (hi - lo).max() <= FLAT:
            flat.append((n, tuple(int(x) for x in np.median(im.reshape(-1, 3), axis=0))))
        c = im.astype(np.int16)
        if a is not None:
            spikes.append(spike(a, b, c))
        a, b = b, c
    zero = np.zeros((1, GW * GH), np.float32)
    s = np.concatenate([zero, np.array(spikes).reshape(-1, GW * GH), zero])[:len(luma)]      # 头尾两帧少一边，不算
    black = [(float(x), float(y)) for x, y in re.findall(r"black_start:([\d.]+) black_end:([\d.]+)", "\n".join(log))]
    return Scan(v.fps, np.stack(luma), black, alone(s, v.time), merge(flat, v.time))
