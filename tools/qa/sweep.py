"""逐帧对照成片和原片的五个数，和切点核对。tools/ref.py 的 sweep、cuts 用它，不单独跑。

五个数（numbers、words）：
  高光颜色  最亮那 7% 的平均颜色：白的有没有被染上色，有颜色的是不是变白了
  清晰度    细节（小尺度起伏）有多强
  平均亮度、反差（亮度的标准差）
  字的亮度  我们的字亮着的地方，原片同一处有多亮（倍数）；没有字是 0
抽帧看图会漏掉换镜那一两帧和整片都在的质感差，逐帧比这几个数漏不掉。

切点核对（misplaced）：每个切点前后两三帧，比它更像前一镜还是后一镜的正常画面。比的是缩略图的明暗起伏（先取对数、去掉大块明暗，
再算相关），整体变暗、变灰、散成网点都不影响。
"""
import sys
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from shots import LUMA, Shot  # noqa: E402

LONG = 480                       # 比较时画面的长边


# ---------------------------------------------------------------- 五个数
def live_box(ims: list[np.ndarray]) -> tuple[int, int, int, int]:
    """几张画面里一直是黑的边（遮幅、竖版补的边）去掉以后的范围：左、上、右、下。"""
    top = np.max([im.max(axis=2) for im in ims], axis=0)
    rows, cols = (np.flatnonzero(np.percentile(top, 98, axis=k) > 24) for k in (1, 0))
    h, w = top.shape
    if len(rows) < h * 0.3 or len(cols) < w * 0.3:            # 几乎全黑：看不出边在哪
        return 0, 0, w, h
    return int(cols[0]), int(rows[0]), int(cols[-1]) + 1, int(rows[-1]) + 1


def gray(im: np.ndarray) -> np.ndarray:
    return cv2.transform(im, LUMA).astype(np.float32)


def numbers(im: np.ndarray) -> list[float]:
    """RGB → [高光亮度, 高光彩度, 清晰度, 平均亮度, 反差]。高光彩度：三个通道最多差几成（对自己的亮度）。"""
    y = gray(im)
    hi = y >= max(float(np.percentile(y, 93)), 60.0)
    c = im[hi].mean(axis=0) if hi.sum() > 200 else np.zeros(3)
    v = float(c @ LUMA[0])
    return [v, float(np.ptp(c)) / max(v, 1.0), float((y - cv2.GaussianBlur(y, (0, 0), 1.6)).std()), float(y.mean()), float(y.std())]


def words(ref: np.ndarray, our: np.ndarray) -> float:
    a, b = gray(ref), gray(our)
    m = (np.ptp(our.astype(np.int16), axis=2) < 34) & (b > 120) & (b - cv2.blur(b, (25, 25)) > 45)          # 我们的字：细小、亮、没有颜色
    if m.sum() < 40:
        return 0.0
    base = lambda g: cv2.erode(cv2.blur(g, (9, 9)), np.ones((9, 9), np.uint8))  # noqa: E731
    lift = np.clip(cv2.dilate(a, np.ones((3, 3), np.uint8)) - base(a), 0, None)[m]
    return float(np.median(lift / np.maximum(b - base(b), 20.0)[m]))


def findings(ref: np.ndarray, our: np.ndarray, word: np.ndarray, shot: np.ndarray) -> list[tuple[str, np.ndarray, np.ndarray, np.ndarray, str]]:
    """逐帧的数 (n, 5) → [(毛病, 哪些帧有, 原片的数, 我们的数, 怎么写)]。shot：每帧属于第几个镜头。
    人物、道具本来就画得不一样，所以只列差得明显的。"""
    lit = (ref[:, 0] > 45) & (our[:, 0] > 45)
    sr, so, dr, do = ref[:, 1], our[:, 1], ref[:, 2], our[:, 2]
    fine = (do + 0.3) / (dr + 0.3)
    level = lambda k, add: np.abs(np.log2((our[:, k] + add) / (ref[:, k] + add)))  # noqa: E731
    usual = np.zeros(len(word))
    for s in set(shot):
        k = (shot == s) & (word > 0)
        usual[shot == s] = np.percentile(word[k], 70) if k.sum() > 4 else 0.0
    return [
        ("原片高光是白的，我们染了色", lit & (sr < 0.28) & (so > sr + 0.30), sr, so, "彩度 {:.2f} → {:.2f}"),
        ("原片高光有颜色，我们是白的", lit & (so < 0.30) & (sr > so + 0.45), sr, so, "彩度 {:.2f} → {:.2f}"),
        ("比原片糊", lit & (fine < 0.42) & (dr > 3), dr, do, "细节 {:.1f} → {:.1f}"),
        ("比原片锐", lit & (fine > 2.6) & (do > 3), dr, do, "细节 {:.1f} → {:.1f}"),
        ("平均亮度差四成以上", level(3, 6) > 0.55, ref[:, 3], our[:, 3], "{:.0f} → {:.0f}"),
        ("反差差七成以上", level(4, 4) > 0.8, ref[:, 4], our[:, 4], "{:.0f} → {:.0f}"),
        ("原片的字已经暗下去，我们还亮着", (word > 0) & (usual > 0.35) & (word < 0.45 * usual), usual, word, "平常是我们的 {:.2f} 倍，这里 {:.2f}"),
    ]


def runs(bad: np.ndarray, shot: np.ndarray, gap: int = 2) -> list[tuple[int, int]]:
    """有毛病的帧归并成段：同一个镜头里、中间断开不超过 gap 帧的算一段。返回下标的 (起, 止)（含）。"""
    n = np.flatnonzero(bad)
    if not len(n):
        return []
    parts = np.split(n, np.flatnonzero((np.diff(n) > gap) | (np.diff(shot[n]) != 0)) + 1)
    return [(int(p[0]), int(p[-1])) for p in parts]


# ---------------------------------------------------------------- 切点核对
def outline(small: np.ndarray, floor: float) -> np.ndarray:
    """缩略图（灰度）→ 只剩明暗起伏，和整体多亮无关。"""
    y = np.log1p(np.maximum(small.astype(np.float32) - floor, 0))
    y = cv2.GaussianBlur(y, (0, 0), 1.2) - cv2.GaussianBlur(y, (0, 0), 14)
    return y / max(float(np.sqrt((y * y).sum())), 1e-3)


def misplaced(small: np.ndarray, first: int, table: list[Shot], reach: int = 2) -> list[tuple[Shot, Shot, int, list[str]]]:
    """small：从第 first 帧起每一帧的灰度缩略图。返回可能差一两帧的切点：[(前一镜, 后一镜, 该挪几帧, 说明)]；挪几帧：负的是提前，0 是拿不准。"""
    floor, light = float(np.percentile(small[::7], 1)), small.reshape(len(small), -1).mean(axis=1)
    have = range(first, first + len(small))
    look = lambda n: outline(small[n - first], floor)  # noqa: E731

    def normal(s: Shot, near: int) -> list[int]:
        """这个镜头的正常画面：够亮、离切点两三帧以外、最近的几帧。"""
        ns = [n for n in range(s.first, s.last + 1) if n in have]
        mid = float(np.median([light[n - first] for n in ns])) if ns else 0.0
        return sorted((n for n in ns if light[n - first] > 0.5 * mid), key=lambda n: abs(n - near))[reach:reach + 4]

    out = []
    for p, q in zip(table, table[1:]):
        if p.last - p.first < 3 or q.last - q.first < 3 or q.how.startswith("转场"):          # 太短的、溶过去的，没有清楚的一刀
            continue
        A, B = ([look(n) for n in normal(s, near)] for s, near in ((p, p.last), (q, q.first)))
        if not A or not B:
            continue
        notes, wrong = [], []
        for n in range(p.last - reach + 1, q.first + reach):
            if n not in have:
                continue
            me = look(n)
            a, b = (max(float((me * k).sum()) for k in g) for g in (A, B))
            mine, other = (a, b) if n <= p.last else (b, a)
            if other > mine + 0.15 and other > 0.35:
                wrong.append(n)
                notes.append(f"第 {n} 帧更像{'后' if n <= p.last else '前'}一镜（{other:.2f} 比 {mine:.2f}）")
        if notes:
            back, on = [n for n in wrong if n <= p.last], [n for n in wrong if n > p.last]
            shift = 0                                             # 只有一边不对、而且紧挨着切点，才说得出该挪到哪
            if back and not on and back[-1] == p.last:
                shift = -len(back)
            elif on and not back and on[0] == q.first:
                shift = len(on)
            out.append((p, q, shift, notes))
    return out
