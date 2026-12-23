#!/usr/bin/env python3
"""自动分段：看每小节鼓、贝斯、人声、伴奏各有多响，把整首歌切成段落，再按响不响、有没有人声起个名字。

analyze.py 在 data/song_config.json 没写 section_bars 时调用它，结果写进 data/audio.json 的 sections，并标上 sections_auto。
切的位置多半对，名字只是猜的：给人听歌确认时（mv.py listen）在页面上拖边界、改名字，改完写回 song_config.json。

  python analysis/sections.py        # 只看 data/audio.json 会切成什么样，不写文件
"""
import argparse
import json
from pathlib import Path

import numpy as np

LEVELS = ("rms", "low", "high", "drums", "bass", "vocal", "other")
HITS = ("kick", "snare", "hat")
PER_SEGMENT, OFF_4, OFF_8, SHORTEST = 9.0, 6.0, 4.0, 2      # 多切一刀的代价；长度不是 4、8 小节的倍数再加；最短几小节


def table(doc: dict) -> tuple[np.ndarray, list[float]]:
    """每小节一行：各轨平均响度、鼓点密度，按全曲的起伏归一。返回 (表, 每小节开头的时刻，末尾多一个歌的结尾)。"""
    edges = [*doc["downbeats"], doc["duration"]]
    if len(edges) > 2 and edges[-1] - edges[-2] < 0.3 * (edges[1] - edges[0]):
        edges.pop(-2)                                                        # 最后剩一点点不算一小节
    fps, cols = doc["fps"], []
    for k in LEVELS:
        e = np.asarray(doc.get(k) or [0.0], float)
        cols.append([e[int(a * fps):max(int(a * fps) + 1, int(b * fps))].mean() if int(a * fps) < len(e) else 0.0 for a, b in zip(edges, edges[1:])])
    for k in HITS:
        t = np.asarray([x if isinstance(x, (int, float)) else x[0] for x in (doc.get("onsets") or {}).get(k) or []], float)
        cols.append([np.count_nonzero((t >= a - 0.03) & (t < b - 0.03)) for a, b in zip(edges, edges[1:])])
    x = np.asarray(cols, float).T
    return (x - x.mean(0)) / np.maximum(x.std(0), 0.35 * np.median(x.std(0)) + 1e-6), edges


def spread(x: np.ndarray) -> np.ndarray:
    """c[i, j]：第 i 到第 j-1 小节放在一段里有多不像（各项离段内平均的平方和）。"""
    zero = np.zeros((1, x.shape[1]))
    s1, s2 = np.vstack([zero, np.cumsum(x, 0)]), np.vstack([zero, np.cumsum(x * x, 0)])
    m = np.maximum(np.arange(len(x) + 1)[None, :] - np.arange(len(x) + 1)[:, None], 1)
    return (s2[None] - s2[:, None]).sum(2) - ((s1[None] - s1[:, None]) ** 2).sum(2) / m


def cut(c: np.ndarray, per=PER_SEGMENT, off4=OFF_4, off8=OFF_8, shortest=SHORTEST) -> list[int]:
    """动态规划：段内每小节越像越好，每多一段付一次代价，长度不成 4、8 小节的再多付。返回每段从第几小节开始。"""
    n = len(c) - 1
    size = np.arange(n + 1)
    price = per + off4 * (size % 4 > 0) + off8 * (size % 8 > 0)
    best, back = np.full(n + 1, np.inf), np.zeros(n + 1, int)
    best[0] = 0.0
    for j in range(1, n + 1):
        i = np.arange(0, max(1, j - shortest + 1))
        cost = best[i] + c[i, j] + (per if j == n else price[j - i])          # 开头和结尾常有不成整数的零头，不多收
        cost[0] = c[0, j] + per
        k = int(np.argmin(cost))
        best[j], back[j] = cost[k], k
    starts, j = [], n
    while j > 0:
        j = int(back[j])
        starts.append(j)
    return starts[::-1]


def names(doc: dict, starts: list[int], edges: list[float]) -> list[str]:
    """按响度、鼓、人声猜名字。同名的编上号，场景里按名字取段落时不会撞。"""
    fps, ends = doc["fps"], [*starts[1:], len(edges) - 1]

    def mean(key):
        e = np.asarray(doc.get(key) or [0.0], float)
        v = np.array([e[int(edges[a] * fps):max(int(edges[a] * fps) + 1, int(edges[b] * fps))].mean() if int(edges[a] * fps) < len(e) else 0.0 for a, b in zip(starts, ends)])
        return v / (v.max() + 1e-9)
    loud, drums, sung = 0.5 * mean("rms") + 0.25 * mean("low") + 0.25 * mean("drums"), mean("drums"), mean("vocal")
    top = loud >= max(0.8 * loud.max(), float(np.quantile(loud, 0.6)))
    out = []
    for i in range(len(starts)):
        last, short = i == len(starts) - 1, ends[i] - starts[i] <= 8
        if i == 0 and not top[i]:
            out.append("前奏")
        elif last and not top[i]:
            out.append("尾奏")
        elif top[i]:
            out.append("高潮")
        elif not last and top[i + 1] and short:
            out.append("推进")
        elif loud[i] < 0.45 and drums[i] < 0.35:
            out.append("安静")
        else:
            out.append("主歌" if sung[i] > 0.4 else "间奏")
    return [f"{n} {out[: i + 1].count(n)}" if out.count(n) > 1 else n for i, n in enumerate(out)]


def suggest(doc: dict) -> list[tuple]:
    """整首歌的段落：[(名字, 从第几小节, 到第几小节)]，开头、结尾用 None 表示歌的头尾，和 song_config.json 的 section_bars 同一种写法。"""
    if len(doc.get("downbeats") or []) < 2 * SHORTEST:
        return [("全曲", None, None)]
    x, edges = table(doc)
    starts = cut(spread(x))
    labels, ends = names(doc, starts, edges), [*starts[1:], None]
    return [(n, None if a == 0 else a, b) for n, a, b in zip(labels, starts, ends)]


def place(rows: list, downbeats: list[float], duration: float) -> list[dict]:
    """小节数换成秒：[(名字, 从第几小节, 到第几小节)] → audio.json 的 sections。超出歌的小节算到结尾。"""
    at = lambda k, edge: edge if k is None else downbeats[k] if 0 <= k < len(downbeats) else (0.0 if k < 0 else duration)
    return [{"name": n, "start": round(at(a, 0.0), 3), "end": round(at(b, duration), 3)} for n, a, b in rows]


if __name__ == "__main__":
    argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter).parse_args()
    d = json.loads(Path("data/audio.json").read_text(encoding="utf-8"))
    for sec, (_, a, b) in zip(place(rows := suggest(d), d["downbeats"], d["duration"]), rows):
        print(f"{sec['start']:7.2f} – {sec['end']:7.2f} 秒  第 {(a or 0) + 1} 小节起  {sec['name']}")
