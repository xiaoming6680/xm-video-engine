"""两版之间画面哪里不一样。

先比压缩数据：引擎只重渲改过的分段，没动的那些字节都一样，用不着解码。剩下的每秒比 4 帧，灰度小图切成 16×9 块，看差得最多的那一块：
整帧平均会被留白冲淡，主体挪了位置，整帧平均差只有 1–3。"""
import sys
from concurrent.futures import ThreadPoolExecutor
from hashlib import md5 as digest
from itertools import count
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "qa"))
from ffmpeg_path import ffprobe  # noqa: E402
from frames import MediaError, iter_frames, video  # noqa: E402

from .store import ROOT, covers  # noqa: E402

GW, GH, BX, BY = 320, 180, 16, 9    # 比对用的灰度帧尺寸，切成 16×9 块（每块 20×20）
BLOCK = 10.0                        # 任一块的平均差超过它（0–255）就算不一样
RATE = 4                            # 每秒比几帧
GAP = 1.0                           # 两处改动隔得比这近就并成一处


def grid(t0: float, t1: float) -> list[float]:
    """[t0, t1) 里要比的时刻：1/4 秒的整数倍，几版之间才对得上。"""
    return [k / RATE for k in range(int(np.ceil(t0 * RATE - 1e-6)), int(np.ceil(t1 * RATE - 1e-6)))]


def groups(v: dict) -> dict[int, tuple[float, str]]:
    """每一组画面（一个关键帧到下一个之前）：从歌的第几毫秒开始 → (到第几秒为止, 这一组全部数据的指纹)。只读文件不解码。"""
    f = ROOT / v["file"]
    rows = [x.split(",") for x in ffprobe("-select_streams", "v:0", "-show_data_hash", "md5", "-show_entries", "packet=pts_time,flags,data_hash", "-of", "csv=p=0", f, timeout=600).split()]
    rows = [(float(t), "K" in flag, md5) for t, flag, md5, *_ in (r for r in rows if len(r) > 2) if t != "N/A"]
    heads, out = [i for i, r in enumerate(rows) if r[1]], {}
    for i, j in zip(heads, [*heads[1:], len(rows)]):
        t = rows[i][0]
        end = rows[j][0] if j < len(rows) else video(f).end
        out[round((t + v["offset"]) * 1000)] = (end + v["offset"], digest("".join(f"{q - t:.4f}{h}" for q, _, h in rows[i:j]).encode()).hexdigest())
    return out


def alike(a: dict, b: dict) -> list[tuple[float, float]]:
    """两版数据完全一样的几段（歌曲秒）：从同一刻开始的同一组画面，每个字节都相同，解出来必定一样。"""
    with ThreadPoolExecutor(2) as ex:
        ga, gb = ex.map(groups, (a, b))
    return [(t / 1000, end) for t, (end, h) in ga.items() if t in gb and gb[t][1] == h]


def samples(v: dict, times: list[float]) -> list[np.ndarray | None]:
    """这一版在歌曲这些时刻屏幕上的灰度小图，一遍解完；那一刻没有画面是 None。"""
    f = ROOT / v["file"]
    info, want, out = video(f), {}, [None] * len(times)
    for k, t in enumerate(times):
        if 0 <= t - v["offset"] < info.end - 1e-3:
            want.setdefault(info.index(t - v["offset"]), []).append(k)
    runs: list[list[int]] = []
    for n in sorted(want):                                   # 隔得远的分开解，不从第一处一路解到最后一处
        if runs and n - runs[-1][1] < info.fps * 3:
            runs[-1][1] = n
        else:
            runs.append([n, n])
    for a, b in runs:
        for n, im in zip(count(a), iter_frames(f, a, b + 1, (GW, GH), "gray")):
            for k in want.get(n, ()):
                out[k] = im.astype(np.int16)
    return out


def differ(fa: np.ndarray, fb: np.ndarray) -> tuple[float, float]:
    """(差最大的一块的平均差 0–255, 不一样的块占画面多少)。"""
    d = np.abs(fa - fb).reshape(BY, GH // BY, BX, GW // BX).mean(axis=(1, 3))
    return float(d.max()), float((d > BLOCK).mean())


def both(a: dict, b: dict, times: list[float]) -> list[tuple[float, float] | None]:
    """这些时刻两版各差多少；有一版没有画面的是 None。"""
    known = alike(a, b)
    need = [t for t in times if not any(x - 1e-6 <= t < y - 1e-6 for x, y in known)]
    got: dict[float, tuple[float, float] | None] = {}
    for k in range(0, len(need), 240):                       # 一分钟一批：小图不全堆在内存里；连着的一批一遍解完
        part = need[k:k + 240]
        with ThreadPoolExecutor(2) as ex:
            fa, fb = ex.map(samples, (a, b), (part, part))
        got.update({t: None if x is None or y is None else differ(x, y) for t, x, y in zip(part, fa, fb)})
    return [got.get(t, (0.0, 0.0)) for t in times]


def changed(new: dict, old: dict, t0: float, t1: float) -> list[list[float]]:
    """新版和旧版在 [t0, t1]（歌曲秒）里哪几处画面不一样：[[起, 止], …]。旧版没有画面的地方也算。"""
    t0, t1 = max(t0, new["t0"]), min(t1, new["t1"])
    times, out = grid(t0, t1), []
    for t, d in zip(times, both(new, old, times)):
        if d is not None and d[0] <= BLOCK:
            continue
        a, b = max(t0, t - 1 / RATE), min(t1, t + 1 / RATE)
        if out and a - out[-1][1] <= GAP:
            out[-1][1] = b
        else:
            out.append([a, b])
    return [[round(a, 2), round(b, 2)] for a, b in out]


def guard(s: dict, v: dict) -> list[dict]:
    """新版本有没有动到认可的段落：每个锁定段和认可的那一版比。每个锁定段都返回一条，没动到的也返回。"""
    by, out = {x["id"]: x for x in s["versions"]}, []
    for seg in s["segments"]:
        p = s["picks"].get(seg["id"]) or {}
        if not p.get("locked") or p.get("pick") not in by or p["pick"] == v["id"]:
            continue
        row = {"seg": seg["id"], "locked": p["pick"], "block": None, "share": 0.0, "hit": False, "why": ""}
        out.append(row)
        if v["t1"] <= seg["t0"] or v["t0"] >= seg["t1"]:
            row["why"] = "这一版没覆盖这段"
        elif not covers(v, seg):
            row["why"] = "只覆盖了一部分，没比；要比就收一版覆盖整段的"
        else:
            try:
                got = [d for d in both(v, by[p["pick"]], grid(seg["t0"], seg["t1"])) if d]
            except MediaError as e:
                got, row["why"] = [], f"读不出帧，没比：{e}"
            if got:
                worst = max(d[0] for d in got)
                row.update(block=round(worst, 1), share=max(d[1] for d in got), hit=worst > BLOCK)
            row["why"] = row["why"] or ("" if got else "读不出帧，没比")
    return out
