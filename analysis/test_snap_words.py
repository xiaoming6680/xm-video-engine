"""snap_words.py 的单测（不需要模型、不需要音频）：python -m unittest analysis/test_snap_words.py"""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent / "snap_words.py"


class SnapWords(unittest.TestCase):
    def run_on(self, doc):
        """120 拍每分钟，第一拍在 0.1 秒：十六分格是 0.1、0.225、0.35……"""
        with tempfile.TemporaryDirectory() as d:
            data = Path(d) / "data"
            data.mkdir()
            (data / "audio.json").write_text(json.dumps({"beats": [0.1 + 0.5 * k for k in range(9)]}), encoding="utf-8")
            (data / "lyrics.json").write_text(json.dumps(doc), encoding="utf-8")
            for _ in range(2):                                  # 跑两遍和跑一遍一样：格子按原来的时间算
                r = subprocess.run([sys.executable, str(SCRIPT)], cwd=d, capture_output=True, text=True, encoding="utf-8", env={**os.environ, "PYTHONUTF8": "1"})
                self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
            return json.loads((data / "lyrics.json").read_text(encoding="utf-8")), r.stdout

    def test_words_land_on_sixteenths(self):
        words = [{"w": "a", "start": 0.13, "end": 0.33}, {"w": "b", "start": 0.36, "end": 0.9}, {"w": "c", "start": 1.6, "end": 1.7}]
        doc, out = self.run_on({"lines": [{"words": words, "start": 0.13, "end": 1.7}], "notes": "x"})
        got = [(w["start"], w["end"]) for w in doc["lines"][0]["words"]]
        self.assertEqual(got, [(0.1, 0.35), (0.35, 0.85), (1.6, 1.725)])
        self.assertEqual((doc["lines"][0]["start"], doc["lines"][0]["end"]), (0.1, 1.725))
        self.assertEqual([w["start_raw"] for w in doc["lines"][0]["words"]], [0.13, 0.36, 1.6])
        self.assertEqual(doc["notes"].count("snapped"), 1)
        self.assertIn("3 words", out)

    def test_hand_written_lyrics_without_notes_or_words(self):
        """手写的歌词数据没有 notes，间奏那一行没有词：以前直接报错退出。"""
        doc, _ = self.run_on({"lines": [{"words": [], "start": 3.0, "end": 3.0}, {"words": [{"w": "a", "start": 0.13, "end": 0.3}]}]})
        self.assertEqual(doc["lines"][1]["words"][0]["start"], 0.1)
        self.assertIn("snapped", doc["notes"])
        doc, out = self.run_on({"lines": []})
        self.assertIn("没有词", out)


if __name__ == "__main__":
    unittest.main()
