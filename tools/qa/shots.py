"""把一支片子按切点分成镜头，并量每个切点之后画面要几帧才稳下来。tools/ref.py 的 shots、pair、tone 用它。

  table = find_shots("参考.mp4")          # [Shot(...), …]
  save(table, "refs/名/shots.json")；load("refs/名/shots.json")

量三样，都是和这个镜头稳下来以后的样子比，所以不管画面内容：
  亮度    平均亮度的倍数。1.3 就是刚切过来亮 1.3 倍
  清晰度  细节（小尺度起伏）占整幅反差的比例，和画面多亮无关。0.3 就是刚切过来糊得只剩三成细节
  饱和度  最亮通道和最暗通道差多少，占最亮通道的比例，也和多亮无关。0.5 就是刚切过来颜色只有一半
三样回到平稳的帧数常常不一样（亮度最快、颜色最慢），照着各打一条关键帧，比只加一下闪白像得多。
"""
import json
import sys
from dataclasses import asdict, dataclass, field
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from frames import DIFF_H, DIFF_W, MediaError, iter_frames, video  # noqa: E402
from seams import events, histogram  # noqa: E402

LUMA = np.float32([[0.2126, 0.7152, 0.0722]])
NAMES = {"luma": "亮度", "sharp": "清晰度", "sat": "饱和度"}
BAND = {"luma": 0.06, "sharp": 0.12, "sat": 0.08}     # 离平稳值多近算稳住了
HOLD = 3                                                # 连着几帧都在范围里才算


@dataclass
class Shot:
    i: int                      # 第几个镜头，从 1 数
    first: int                  # 第一帧、最后一帧（含）
    last: int
    start: float                # 秒
    end: float
    how: str                    # 怎么切过来的：切 / 转场 n 帧 / 片头
    settle: dict = field(default_factory=dict)   # {"luma": {"ratio": 刚切过来是平稳时的几倍, "frames": 几帧稳住（None = 没稳）, "ramp": [前 24 帧的倍数]}, "sharp": …, "sat": …}

    @property
    def middle(self) -> int:
        return (self.first + self.last) // 2


def measure(im: np.ndarray) -> tuple[float, float, float, np.ndarray]:
    """一帧 RGB → (平均亮度 0–255, 清晰度, 饱和度, 灰度小图)。"""
    y = cv2.transform(im, LUMA)
    f = y.astype(np.float32)
    r, g, b = cv2.split(im)
    top = float(cv2.max(cv2.max(r, g), b).mean())
    low = float(cv2.min(cv2.min(r, g), b).mean())
    fine = f - cv2.GaussianBlur(f, (0, 0), 1.5)
    return float(f.mean()), float(fine.var() / (f.var() + 4)), (top - low) / (top + 2), cv2.resize(y, (DIFF_W, DIFF_H), interpolation=cv2.INTER_AREA)


def settle(m: np.ndarray, fps: float, band: float) -> dict:
    """一条量从切点起的变化 → 刚切过来是平稳值的几倍、第几帧稳住、前 24 帧各是几倍。平稳值取镜头后半段（长镜头取 0.75–1.5 秒）的中位数。"""
    n = min(len(m), round(1.5 * fps))
    tail = m[n // 2:n]
    s = float(np.median(tail))
    ramp = m[:24] / max(s, 1e-6)
    ok = np.abs(m[:n] - s) <= max(band * abs(s), 3 * float(np.median(np.abs(tail - s))))
    k = next((i for i in range(n - HOLD + 1) if ok[i:i + HOLD].all()), None)
    return {"ratio": round(float(ramp[0]), 2), "frames": k, "ramp": [round(float(x), 2) for x in ramp]}


def find_shots(path, t0: float | None = None, t1: float | None = None) -> list[Shot]:
    v = video(path)
    first, last = v.span(t0, t1)
    M, H, d, prev = [], [], [], None
    for im in iter_frames(path, first, last, v.fit(min(640, v.width))):
        *row, small = measure(im)
        M.append(row)
        H.append(histogram(small))
        small = small.astype(np.float32)
        if prev is not None:
            d.append(float(np.abs(small - prev).mean()))
        prev = small
    if not M:
        raise MediaError("这一段没有画面：检查时间范围")
    M, ev = np.array(M), events(np.array(d), np.array(H), v.fps)
    edges = [0] + [k0 + 1 for k0, _ in ev] + [len(M)]
    how = ["片头" if first == 0 else "开头"] + ["切" if k1 == k0 else f"转场 {k1 - k0 + 1} 帧" for k0, k1 in ev]
    out = []
    for i, (a, b) in enumerate(zip(edges, edges[1:])):
        s = Shot(i + 1, first + a, first + b - 1, round(v.time(first + a), 3), round(v.time(first + b), 3), how[i])
        if b - a >= 2 * HOLD:                             # 太短的镜头谈不上稳不稳
            s.settle = {k: settle(M[a:b, j], v.fps, BAND[k]) for j, k in enumerate(NAMES)}
        out.append(s)
    return out


SIDES = {"luma": ("先亮", "先暗"), "sharp": ("先锐", "先糊"), "sat": ("先艳", "先灰")}


def summary(table: list[Shot]) -> str:
    """切过来以后有没有成套的变化：先亮还是先暗、先糊还是先锐、先灰还是先艳，各有多少个切点，中位数是几倍、几帧回来。"""
    rows, seen = [], [s for s in table if s.settle and s.i > 1]
    for k, (up, down) in SIDES.items():
        for name, hit in ((up, [s.settle[k] for s in seen if s.settle[k]["ratio"] > 1.15]), (down, [s.settle[k] for s in seen if s.settle[k]["ratio"] < 0.85])):
            hit = [x for x in hit if x["frames"]]
            if len(hit) >= max(3, len(seen) * 0.1):
                rows.append(f"{name} {len(hit)} 个（×{np.median([x['ratio'] for x in hit]):.2f}，{np.median([x['frames'] for x in hit]):.0f} 帧回来）")
    return f"量得出回稳的切点 {len(seen)} 个：" + ("，".join(rows) or "切过来就是稳的，没有成套的变化")


def save(table: list[Shot], path, fps: float, source: str) -> None:
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    Path(path).write_text(json.dumps({"source": source, "fps": fps, "shots": [asdict(s) for s in table]}, ensure_ascii=False, indent=1), encoding="utf-8")


def load(path) -> list[Shot]:
    try:
        return [Shot(**s) for s in json.loads(Path(path).read_text(encoding="utf-8"))["shots"]]
    except (OSError, ValueError, KeyError, TypeError) as e:
        raise MediaError(f"{path} 不是 ref.py shots 写的镜头表（{type(e).__name__}）") from None
