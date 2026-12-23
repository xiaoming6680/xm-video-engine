"""自动分段的自测：python analysis/test_sections.py。用算出来的假数据，不要歌。"""
import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import sections as S


def song(blocks, bar=2.0, fps=100, seed=1):
    """blocks：[(几小节, {轨: 响度})]。每小节响度加一点随机，像真歌。"""
    rng, n = np.random.default_rng(seed), sum(b for b, _ in blocks)
    d = {"fps": fps, "duration": n * bar, "downbeats": [round(i * bar, 3) for i in range(n)], "onsets": {}}
    for k in S.LEVELS:
        d[k] = [float(np.clip(v.get(k, 0.05) + rng.normal(0, 0.03), 0, 1)) for m, v in blocks for _ in range(m) for _ in range(int(bar * fps))]
    d["onsets"]["kick"] = [[t + bar * q / 4, 1.0] for (t, on) in zip(d["downbeats"], [v.get("drums", 0) > 0.3 for m, v in blocks for _ in range(m)]) if on for q in range(4)]
    return d


QUIET, VERSE, LOUD = {"rms": 0.2, "other": 0.4}, {"rms": 0.5, "low": 0.4, "drums": 0.5, "bass": 0.5, "vocal": 0.7, "other": 0.3}, {"rms": 0.95, "low": 0.9, "drums": 0.95, "bass": 0.9, "vocal": 0.6, "other": 0.9}


class Sections(unittest.TestCase):
    def test_cuts_where_it_changes(self):
        got = S.suggest(song([(4, QUIET), (16, VERSE), (8, LOUD), (8, VERSE), (16, LOUD), (4, QUIET)]))
        self.assertEqual([a or 0 for _, a, _ in got], [0, 4, 20, 28, 36, 52])
        self.assertEqual([n for n, _, _ in got], ["前奏", "主歌", "高潮 1", "推进", "高潮 2", "尾奏"])
        self.assertIsNone(got[-1][2])

    def test_same_all_the_way_is_one_piece(self):
        self.assertEqual(len(S.suggest(song([(24, VERSE)]))), 1)

    def test_too_short_to_cut(self):
        self.assertEqual(S.suggest(song([(3, VERSE)])), [("全曲", None, None)])

    def test_place(self):
        bars = [0.5, 2.5, 4.5, 6.5]
        self.assertEqual(S.place([("甲", None, 2), ("乙", 2, None)], bars, 8.0), [{"name": "甲", "start": 0.0, "end": 4.5}, {"name": "乙", "start": 4.5, "end": 8.0}])
        self.assertEqual(S.place([("甲", 1, 9)], bars, 8.0)[0], {"name": "甲", "start": 2.5, "end": 8.0})          # 超出歌的算到结尾


if __name__ == "__main__":
    unittest.main()
