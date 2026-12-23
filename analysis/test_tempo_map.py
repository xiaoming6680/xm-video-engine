"""手动指定节拍的测试：analysis/tempo_map.py，和 analyze.py 认不认它（装了 librosa 才跑，拿现做的合成曲）。

  python -m unittest analysis/test_tempo_map.py
"""
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import tempo_map as T  # noqa: E402


class Read(unittest.TestCase):
    def test_forms(self):
        self.assertEqual(T.read({"bpm_hint": 134}), (None, None))
        self.assertEqual(T.read({"first_downbeat": 0}), (0, None))
        self.assertEqual(T.read({"tempo_map": [[0, 120], [60.5, 90]]}), (None, [(0.0, 120.0), (60.5, 90.0)]))

    def test_mistakes_are_explained(self):
        for cfg, why in (({"first_downbeat": "1.9"}, "第几秒"), ({"first_downbeat": -1}, "第几秒"), ({"tempo_map": [120]}, "[[秒, BPM]"),
                         ({"tempo_map": [[0, 120], [0, 90]]}, "从小到大"), ({"tempo_map": [[120, 0.5]]}, "先写秒")):
            with self.assertRaises(ValueError) as e:
                T.read(cfg)
            self.assertIn(why, str(e.exception))


class Grid(unittest.TestCase):
    def test_every_section_starts_on_a_beat(self):
        """前一段的 BPM 写得差一点（120.1）：变速那一刻照样正好是一拍，没攒下误差。"""
        beats, tempo, notes = T.grid([(0, 120.1), (32, 90)], None, 48)
        self.assertEqual(notes, [])
        self.assertEqual(len(beats), 64 + 25)
        self.assertEqual(beats[64], 32)
        np.testing.assert_allclose(beats[:4], [0, 0.5, 1, 1.5])
        np.testing.assert_allclose(np.diff(beats[64:]), 60 / 90)
        self.assertAlmostEqual(tempo[0], 120)
        self.assertEqual(tempo[64], 90)
        self.assertEqual(T.main_bpm(tempo), 120)

    def test_first_downbeat_wins_over_the_first_row(self):
        beats, tempo, _ = T.grid([(0, 120), (8.75, 60)], 0.75, 20)
        self.assertEqual((beats[0], beats[16], tempo[15], tempo[16]), (0.75, 8.75, 120, 60))
        beats, tempo, _ = T.grid([(0, 120), (4, 60)], 6, 20)               # 强拍在变速以后：用那时候的速度
        self.assertEqual((beats[0], beats[1]), (6, 7))

    def test_warns(self):
        why = lambda *a: "；".join(T.grid(*a)[2])  # noqa: E731
        self.assertIn("不是 4 的倍数", why([(0, 120), (5, 90)], None, 20))
        self.assertIn("不是整数", why([(0, 120), (8.2, 90)], None, 20))
        self.assertIn("没用上", why([(0, 120), (30, 90)], None, 20))
        with self.assertRaisesRegex(ValueError, "只有 20.0 秒"):
            T.grid([(0, 120)], 25, 20)


@unittest.skipUnless(importlib.util.find_spec("librosa"), "没装 librosa")
class Analyze(unittest.TestCase):
    """合成曲 124 BPM、第 0 秒就是强拍；和弦故意每小节最后一拍换，自动找会把小节线找错。"""

    @classmethod
    def setUpClass(cls):
        import soundfile as sf
        cls.tmp = tempfile.TemporaryDirectory(prefix="节拍!")
        cls.addClassCleanup(cls.tmp.cleanup)
        cls.d = Path(cls.tmp.name)
        subprocess.run([sys.executable, str(HERE.parent / "tools/make_test_song.py"), "--bpm", "124", "--bars", "12", "--root", str(cls.d)], check=True, capture_output=True)
        x, sr = sf.read(cls.d / "audio/song.wav", always_2d=True)
        beat = np.arange(len(x)) / sr * 124 / 60
        f = np.array([220, 247, 196, 262])[((beat + 1) // 4).astype(int) % 4]
        tone = np.repeat(np.sin(2 * np.pi * np.cumsum(f) / sr)[:, None] * 0.1, x.shape[1], axis=1)
        for name, y in (("stems4/drums", x), ("stems4/bass", tone), ("stems4/other", tone), ("stems/vocals", tone)):
            (cls.d / "audio" / name).parent.mkdir(exist_ok=True)
            sf.write(cls.d / "audio" / f"{name}.wav", y, sr)

    def go(self, cfg: dict | None, ok=True):
        f = self.d / "data/song_config.json"
        f.write_text(json.dumps(cfg or {}), encoding="utf-8")
        r = subprocess.run([sys.executable, str(HERE / "analyze.py")], cwd=self.d, capture_output=True, text=True, encoding="utf-8", env={**os.environ, "PYTHONUTF8": "1"})
        self.assertEqual(r.returncode == 0, ok, r.stdout + r.stderr)
        return json.loads((self.d / "data/audio.json").read_text(encoding="utf-8")) if ok else r.stdout + r.stderr

    def test_by_hand(self):
        auto = self.go(None)
        self.assertNotIn("manual", auto)
        self.assertGreater(min(auto["downbeats"][0], 4 * 60 / 124 - auto["downbeats"][0]), 0.3)      # 自动找的小节线错了
        a = self.go({"first_downbeat": 0.0, "section_bars": [["a", None, 4], ["b", 4, None]]})
        self.assertEqual((a["beats"][0], a["bpm"]), (0, auto["bpm"]))
        self.assertEqual(a["sections"][1]["start"], round(a["downbeats"][4], 3))
        half = round(16 * 60 / 124, 4)
        b = self.go({"tempo_map": [[0, 124], [half, 62]]})
        self.assertEqual(set(b) - set(auto), {"manual"})
        self.assertEqual((b["beats"][16], b["tempo"][16], len(b["tempo"])), (half, 62, len(b["beats"])))
        self.assertAlmostEqual(b["tempo"][15], 124, delta=0.01)
        self.assertEqual(b["downbeats"], b["beats"][::4])
        self.assertEqual(b["onsets"], auto["onsets"])
        self.assertIn("只有", self.go({"first_downbeat": 500}, ok=False))


if __name__ == "__main__":
    unittest.main()
