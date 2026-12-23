"""听歌确认的自测：python tools/test_listen.py。在临时文件夹里造一份分析结果，不要歌，不开浏览器（页面在 app/tests/listen.e2e.ts）。"""
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
_dir = tempfile.TemporaryDirectory()
os.chdir(_dir.name)                                          # filmkit 按当前目录认项目，要在导入之前换好
sys.path.insert(0, str(HERE))
from filmkit import song  # noqa: E402

BARS = [1.0 + 2 * i for i in range(10)]


class Listen(unittest.TestCase):
    def setUp(self):
        song.DATA.mkdir(exist_ok=True)
        for f in song.DATA.iterdir():
            f.unlink()
        self.put("audio.json", {"duration": 21.0, "bpm": 120, "fps": 100, "beats": [1 + i / 2 for i in range(40)], "downbeats": BARS, "rms": [0, 0.5, 1, 2], "onsets": {"kick": [[1, 0.5]], "vocal": [[3, 1]]},
                                "sections": [{"name": "前奏", "start": 0.0, "end": 5.0}, {"name": "高潮", "start": 5.0, "end": 21.0}], "sections_auto": True})
        self.put("lyrics.json", {"lines": [{"start": 1, "end": 2, "words": [{"w": "甲", "start": 1, "end": 2}]}, {"start": 3, "end": 4, "words": [{"w": "乙", "start": 3, "end": 4}]}]})

    def put(self, name, x):
        (song.DATA / name).write_text(json.dumps(x), encoding="utf-8")

    def test_what_the_page_gets(self):
        d = song.summary()
        self.assertEqual((d["first"], d["auto"], d["heard"], d["stems"]), (1.0, True, False, []))
        self.assertEqual(d["events"], {"kick": [[1, 0.5, 0]], "vocal": [[3, 1, 0]]})                  # 没跑 events.py：用鼓点和人声起音
        import base64
        self.assertEqual(list(base64.b64decode(d["level"]["rms"])), [0, 128, 255, 255])

    def test_events_replace_onsets(self):
        self.put("events.json", {"events": [{"t": 2, "type": "riser", "s": 1, "end": 5}]})
        self.assertEqual(song.summary()["events"], {"riser": [[2, 1, 5]], "vocal": [[3, 1, 0]]})

    def test_no_analysis(self):
        (song.DATA / "audio.json").unlink()
        with self.assertRaisesRegex(ValueError, "尚未分析"):
            song.summary()

    def test_confirm_as_is_changes_nothing(self):
        song.apply({"done": True, "sections": [["前奏", 0], ["高潮", 2]]})
        self.assertEqual(song.read(song.HEARD)["changed"], [])
        self.assertTrue(song.heard())
        self.assertEqual(song.read(song.CONFIG)["section_bars"], [["前奏", None, 2], ["高潮", 2, None]])          # 点过头的段落写死，重跑分析也不会变

    def test_sections_apply_without_rerun(self):
        self.put("song_config.json", {"bpm_hint": 120})
        d = song.apply({"done": True, "sections": [["前奏", 0], ["副歌", 4]]})
        self.assertEqual([(s["name"], s["start"], s["end"]) for s in d["sections"]], [("前奏", 0.0, 9.0), ("副歌", 9.0, 21.0)])
        self.assertFalse(d["auto"])
        self.assertEqual(song.read(song.HEARD)["changed"], ["段落"])
        self.assertEqual(song.read(song.CONFIG)["bpm_hint"], 120)                                      # 原来写的别的设置还在

    def test_new_analysis_needs_a_new_listen(self):
        song.apply({"done": True})
        a = song.read(song.DATA / "audio.json")
        a["bpm"] = 121
        self.put("audio.json", a)
        self.assertFalse(song.heard())

    def test_shift_lyrics_keeps_the_original(self):
        song.apply({"lyrics": [[1, -0.25]]})
        song.apply({"lyrics": [[1, -0.25]]})
        lines = song.read(song.DATA / "lyrics.json")["lines"]
        self.assertEqual((lines[0]["start"], lines[1]["start"], lines[1]["words"][0]["end"]), (1, 2.5, 3.5))
        self.assertEqual(song.read(song.DATA / "lyrics.before.json")["lines"][1]["start"], 3)

    def test_only_known_stems(self):
        self.assertIsNone(song.stem("../data/lyrics"))


if __name__ == "__main__":
    try:
        unittest.main()
    finally:
        os.chdir(HERE)
        _dir.cleanup()
