"""两边画面的明暗和颜色差多少，和补上这个差的调色曲线。tools/ref.py tone 用它。

  ours, ref = gather([(我们的帧, 原片的帧), …])        # 同一刻的 RGB 帧，去掉黑边和细小的亮字，像素摊平成 (n, 3)，0–1
  stats(ref)                                            # 亮度的 5 / 25 / 50 / 75 / 95 分位、色度（都是 0–255）
  c = fit(ours, ref)                                    # (3, 33)：红、绿、蓝各一条曲线，33 个点均匀铺在输入 0–1 上
  stats(apply(ours, c))                                 # 套上曲线以后

只比整体分布，不管哪个像素对哪个像素，所以两边构图差一点不要紧；一个镜头求一条，不逐帧跟，原片的闪动不会被烘进来。
代价是两边主体颜色不同时，照着分布硬对会把颜色带偏（一边棕发一边紫发，紫发会发绿），所以颜色默认只在暗部跟（fit 的 color）。
看分位而不看平均：平均亮度对上了，暗部被抬灰、亮部被压平照样看不出来。

求法：我们的每个分位要落到原片的同一个分位上。曲线写成起点加 32 段斜率，用带上下限的最小二乘一次求出：
  - 斜率限制在 0.1–3.2，所以一定单调，也不会把噪点放大得太狠；我们的画面本来就很暗时上限更低（暗处的分位全是噪点，少动）
  - 相邻两段的斜率不能差太多（平滑）；我们没有画面的亮部平顺地接到白，纯白仍是纯白，不会提前顶死
"""
import json
import sys
from pathlib import Path

import cv2
import numpy as np
from scipy.interpolate import PchipInterpolator
from scipy.optimize import lsq_linear

sys.path.insert(0, str(Path(__file__).resolve().parent))
from frames import MediaError  # noqa: E402

W = np.float32([0.2126, 0.7152, 0.0722])
PCT = (5, 25, 50, 75, 95)
KNOTS = np.linspace(0, 1, 33)
FIT_PCT = np.r_[0.5, np.arange(1, 100), 99.5]
SLOPE = (0.1, 3.2)              # 曲线斜率的下限、上限
DARK = 0.07                     # 我们的平均亮度低于它就少动
NEAR = 5                        # 0–255：差这么多以内算对上了，亮处放宽到 10%


# ---------------------------------------------------------------- 取像素、量
def usable(ims: list[np.ndarray], text: bool = False) -> np.ndarray:
    """哪些像素拿来比：几张图里任何一张的整行、整列黑边不算；细小的亮字不算（text=True 时算进去）。"""
    ok = np.ones(ims[0].shape[:2], bool)
    for im in ims:
        dark = im.max(axis=2) < 6
        ok &= ~(dark.all(axis=1)[:, None] | dark.all(axis=0)[None])
        if not text:                                       # 又亮又细：比周围亮得多，宽又不到 9 像素（640 宽的小图里，字的笔画都比它细）
            low = im.min(axis=2)
            ink = (low > 165) & (cv2.morphologyEx(low, cv2.MORPH_TOPHAT, np.ones((9, 9), np.uint8)) > 60)
            ok &= cv2.dilate(ink.astype(np.uint8), np.ones((5, 5), np.uint8)) == 0
    return ok


def gather(pairs: list[tuple[np.ndarray, np.ndarray]], text: bool = False, most: int = 60000) -> tuple[np.ndarray, np.ndarray]:
    """同一刻的 (我们, 原片) 几对帧（一样大的 RGB uint8）→ 两边能比的像素，(n, 3)，0–1，太多就均匀抽掉。"""
    a, b = [], []
    for x, y in pairs:
        ok = usable([x, y], text)
        a.append(x[ok])
        b.append(y[ok])
    x, y = np.concatenate(a), np.concatenate(b)
    k = max(1, len(x) // most)
    return x[::k].astype(np.float32) / 255, y[::k].astype(np.float32) / 255


def stats(px: np.ndarray) -> np.ndarray:
    """[5, 25, 50, 75, 95 分位的亮度, 色度]，0–255。色度 = 最亮通道减最暗通道的平均。"""
    return np.r_[np.percentile(px @ W, PCT), (px.max(axis=1) - px.min(axis=1)).mean()] * 255


def off(ours: np.ndarray, ref: np.ndarray) -> np.ndarray:
    """六个数里哪些对不上（stats 的结果）。"""
    return np.abs(ours - ref) > np.maximum(NEAR, 0.1 * ref)


def verdict(ours: np.ndarray, ref: np.ndarray) -> str:
    """差在哪，用人会说的话。"""
    d, bad, out = ours - ref, off(ours, ref), []
    if bad[0]:
        out.append("黑位抬高，发灰" if d[0] > 0 else "暗部压死")
    if bad[4]:
        out.append("高光不到顶" if d[4] < 0 else "高光太亮")
    if bad[1:4].any():
        out.append("整体偏亮" if d[1:4].sum() > 0 else "整体偏暗")
    if bad[5]:
        out.append("颜色偏淡" if d[5] < 0 else "颜色偏艳")
    return "、".join(out)


# ---------------------------------------------------------------- 求曲线
def fit_curve(x: np.ndarray, y: np.ndarray, top: float = SLOPE[1]) -> np.ndarray:
    """一条曲线（33 个点，0–1）：让 x 的分布变成 y 的分布。"""
    X, Y = np.percentile(x, FIT_PCT), np.percentile(y, FIT_PCT)
    m = len(KNOTS) - 1
    w = 1 / (0.004 * np.sqrt(len(X)))                       # 差一级（1/255）算一份
    hit = np.c_[np.ones(len(X)), np.clip(X[:, None] - KNOTS[None, :-1], 0, 1 / m)] * w     # 起点 + 各段斜率 × 在那一段里走了多远
    smooth = np.c_[np.zeros(m - 1), np.diff(np.eye(m), axis=0)]
    white = np.r_[1.0, np.full(m, 1 / m)] * 8
    s = lsq_linear(np.vstack([hit, smooth, white]), np.r_[Y * w, np.zeros(m - 1), 8.0],
                   bounds=(np.r_[0.0, np.full(m, SLOPE[0])], np.r_[1.0, np.full(m, top)])).x
    return np.clip(s[0] + np.r_[0, np.cumsum(s[1:])] / m, 0, 1)


def fit(ours: np.ndarray, ref: np.ndarray, color: float = 0.25) -> np.ndarray:
    """三通道曲线 (3, 33)。color 是颜色跟多少：1 = 三个通道各求各的；0 = 只对明暗，三条一样；中间的值在暗部跟得多、越亮跟得越少。
    默认 0.25：底色、阴影的偏色跟过去，亮的主体（人物的头发、皮肤）不会被原片主体的颜色带偏。两边内容一样时用 1。"""
    y = ours @ W
    top = 1 + (SLOPE[1] - 1) * min(1.0, float(y.mean()) / DARK)
    both = fit_curve(y, ref @ W, top)
    if color <= 0:
        return np.stack([both] * 3)
    each = np.stack([fit_curve(ours[:, c], ref[:, c], top) for c in range(3)])
    follow = color + (1 - color) * min(1.0, 3.2 * color) * np.exp(-KNOTS / 0.27)
    return np.maximum.accumulate(both + (each - both) * follow, axis=1)


def apply(px: np.ndarray, curves: np.ndarray) -> np.ndarray:
    return np.stack([np.interp(px[:, c], KNOTS, curves[c]) for c in range(3)], axis=1).astype(np.float32)


def chain(first, then: np.ndarray) -> np.ndarray:
    """先过 first（grade.json 里已有的，几个点都行，点之间单调平滑）再过 then，合成一条。"""
    mids = [np.clip(PchipInterpolator(np.linspace(0, 1, len(old)), old)(KNOTS), 0, 1) for old in first]
    return np.array([np.interp(mid, KNOTS, then[c]) for c, mid in enumerate(mids)])


# ---------------------------------------------------------------- grade.json（app/src/engine/grade.ts 读它）
def read_grades(path: Path) -> dict:
    if not path.exists():
        return {}
    try:
        d = json.loads(path.read_text(encoding="utf-8") or "{}")
    except ValueError as e:
        raise MediaError(f"{path} 不是合法的 JSON：{e}") from None
    if not isinstance(d, dict):
        raise MediaError(f"{path} 最外层要是 {{ 镜头: {{ \"curve\": … }} }}")
    return d


def write_grades(path: Path, grades: dict) -> None:
    """一个镜头一行，按时间排（条目 id 排在后面），改了哪个镜头 git diff 一眼看得出。"""
    order = sorted(grades, key=lambda k: (0, float(k), "") if k.replace(".", "", 1).isdigit() else (1, 0.0, k))
    rows = [f" {json.dumps(k, ensure_ascii=False)}: {json.dumps(grades[k], ensure_ascii=False, separators=(',', ':'))}" for k in order]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("{\n" + ",\n".join(rows) + "\n}\n" if rows else "{}\n", encoding="utf-8")
