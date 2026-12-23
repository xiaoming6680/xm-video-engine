"""人手指定的节拍 → 每一拍的时刻。analyze.py 用，不单独跑。写在 data/song_config.json：

  {"first_downbeat": 1.93}                       第一小节的强拍在第几秒。速度照旧自动量，小节从这里数起
  {"tempo_map": [[0, 124], [62.4, 140]]}         中途变速：从第几秒起是多少 BPM，速度就不自动量了

tempo_map 的规矩：
- 第二条往后，写的秒数就是一拍正好落下的时刻（一般是换段的那个强拍）。这样每一段各自对准，前一段的 BPM 差一点也不会一路攒着错下去
- 两处之间的拍数取整、均匀排开；BPM 和时刻对不上（差出四分之一拍以上）会提醒
- 第一小节的强拍：写了 first_downbeat 就是它，第一条的秒数只表示「从这时起是这个速度」；没写就是第一条的秒数
- 引擎的小节是从头每 4 拍一数的（第 k 小节 = 第 4k 拍），所以变速处要落在小节线上，前一段得是 4 的整数倍拍；不是的话会提醒
渐慢、渐快：每一两小节写一条。
"""
import numpy as np

BPM_MIN, BPM_MAX = 20.0, 400.0


def read(cfg: dict) -> tuple[float | None, list[tuple[float, float]] | None]:
    """song_config.json 的内容 → (first_downbeat, tempo_map)，没写的是 None；写错了抛 ValueError，文字直接给人看。"""
    num = lambda x: isinstance(x, (int, float)) and not isinstance(x, bool) and np.isfinite(x)  # noqa: E731
    first, rows = cfg.get("first_downbeat"), cfg.get("tempo_map")
    if first is not None and (not num(first) or first < 0):
        raise ValueError(f"song_config.json 的 first_downbeat 要写第几秒，不是 {first!r}")
    if not rows:
        return first, None
    if not isinstance(rows, list) or any(not isinstance(r, list) or len(r) != 2 or not num(r[0]) or not num(r[1]) for r in rows):
        raise ValueError(f"song_config.json 的 tempo_map 要写成 [[秒, BPM], …]，不是 {rows!r}")
    if any(b[0] <= a[0] for a, b in zip(rows, rows[1:])) or rows[0][0] < 0:
        raise ValueError("song_config.json 的 tempo_map 要按时间从小到大写")
    bad = [r for r in rows if not BPM_MIN <= r[1] <= BPM_MAX]
    if bad:
        raise ValueError(f"song_config.json 的 tempo_map 里 {bad[0]} 的 BPM 不对：先写秒，再写 BPM（{BPM_MIN:g}–{BPM_MAX:g}）")
    return first, [(float(t), float(b)) for t, b in rows]


def grid(rows: list[tuple[float, float]], first: float | None, duration: float) -> tuple[np.ndarray, np.ndarray, list[str]]:
    """每一拍的时刻（从第一小节的强拍到歌结束）、每一拍的 BPM，和要提醒人的话。"""
    first = rows[0][0] if first is None else first
    if first >= duration:
        raise ValueError(f"第一小节的强拍写在第 {first:g} 秒，歌只有 {duration:.1f} 秒")
    start = [b for t, b in rows if t <= first][-1:] or [rows[0][1]]
    marks = [(first, start[0])] + [(t, b) for t, b in rows if first < t < duration]
    beats, tempo, notes = [], [], [f"第 {t:g} 秒的变速在歌结束以后，没用上" for t, _ in rows if t >= duration]
    for (t0, bpm), (t1, _) in zip(marks, marks[1:]):
        exact = (t1 - t0) * bpm / 60
        n = max(1, round(exact))
        if abs(exact - n) > 0.25:
            notes.append(f"{t0:g}–{t1:g} 秒按 {bpm:g} BPM 是 {exact:.2f} 拍，不是整数：时刻或 BPM 有一个不准，先按 {n} 拍排（等于 {60 * n / (t1 - t0):.2f} BPM）")
        if n % 4:
            notes.append(f"{t0:g}–{t1:g} 秒是 {n} 拍，不是 4 的倍数：从 {t1:g} 秒起小节线会错开 {n % 4} 拍（引擎从头每 4 拍算一小节）")
        beats.append(t0 + (t1 - t0) * np.arange(n) / n)
        tempo.append(np.full(n, 60 * n / (t1 - t0)))
    t0, bpm = marks[-1]
    beats.append(t0 + 60 / bpm * np.arange(int((duration - t0) * bpm / 60) + 1))
    tempo.append(np.full(len(beats[-1]), bpm))
    return np.concatenate(beats), np.concatenate(tempo), notes


def main_bpm(tempo: np.ndarray) -> float:
    """占时间最长的那个速度：audio.json 只能写一个 bpm 的地方用它。"""
    vals, back = np.unique(np.round(tempo, 3), return_inverse=True)
    return float(vals[np.argmax(np.bincount(back, weights=60 / tempo))])
