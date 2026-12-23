"""tools/master_audio.py 的测试：声音都现做，不需要真歌。

  python -m unittest tools/test_master_audio.py
"""
import subprocess
import sys
import tempfile
import unittest
import wave
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import master_audio as M  # noqa: E402
from check_video import MAX_AV_SAMPLES, av_offset, loudness  # noqa: E402
from ffmpeg_path import MediaError, ffmpeg, probe, stream  # noqa: E402
from frames import decode_audio, video  # noqa: E402

SR = 48000
QUIET = lambda *a, **k: None  # noqa: E731


def song(path: Path, gain: float, secs: float = 6.0) -> Path:
    """有鼓点、有高频的合成曲；gain 大了就削顶，像压得很满的母带。"""
    rng = np.random.default_rng(4)
    t = np.arange(int(secs * SR)) / SR
    x = np.stack([0.5 * np.sin(2 * np.pi * 110 * t) + 0.25 * np.sin(2 * np.pi * (3000 + d) * t) for d in (0, 40)], axis=1)
    x += rng.standard_normal(x.shape) * 0.25 * (0.3 + np.exp(-(t % 0.5) * 12))[:, None]
    y = (np.clip(x * gain, -0.999, 0.999) * 32767).astype(np.int16)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(y.tobytes())
    return path


class Temp(unittest.TestCase):
    def setUp(self):
        t = tempfile.TemporaryDirectory(prefix="母带!")
        self.addCleanup(t.cleanup)
        self.d = Path(t.name)

    def film(self, secs: float = 4.0) -> Path:
        out = self.d / "无声.mp4"
        ffmpeg("-y", "-f", "lavfi", "-i", f"testsrc=s=128x72:r=30:d={secs}", "-vf", "setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709",
               "-c:v", "libx264", "-pix_fmt", "yuv420p", out)
        return out


class Master(Temp):
    def test_loud_song_is_only_shaved(self):
        """压得很满的歌：编完不超 −1 dBTP，响度掉得比「整体调低到不超」少。"""
        s = song(self.d / "响.wav", 1.5)
        over = M.master(s, self.d / "a.m4a", ceiling=99, log=QUIET).peak + 1
        r = M.master(s, self.d / "a.m4a", log=QUIET)
        lufs, peak = loudness(str(self.d / "a.m4a"))
        self.assertLessEqual(peak, -1.0)
        self.assertIsNotNone(r.limit)
        self.assertAlmostEqual(r.lufs, lufs, delta=0.11)
        self.assertGreater(over, 1)
        self.assertGreater(r.lufs, r.plain - over)

    def test_quiet_song_is_left_alone(self):
        r = M.master(song(self.d / "轻.wav", 0.3), self.d / "a.m4a", log=QUIET)
        self.assertIsNone(r.limit)
        self.assertAlmostEqual(r.lufs, loudness(str(self.d / "轻.wav"))[0], delta=0.3)

    def test_wav_start_and_length(self):
        s = song(self.d / "s.wav", 0.5)
        M.master(s, self.d / "b.wav", start=1.25, dur=2, log=QUIET)
        a, b = decode_audio(s, 1.25, 2), decode_audio(self.d / "b.wav", 0, 9)
        self.assertEqual(len(b), 2 * SR)
        self.assertLess(np.abs(a - b).max(), 2e-3)

    def test_fades(self):
        M.master(song(self.d / "s.wav", 0.5), self.d / "b.wav", dur=4, fade_in=0.5, fade_out=1, log=QUIET)
        b = np.abs(decode_audio(self.d / "b.wav", 0, 9))
        self.assertLess(b[:200].max(), 0.01)
        self.assertLess(b[-200:].max(), 0.01)
        self.assertGreater(b[SR:2 * SR].max(), 0.2)

    def test_mistakes_are_explained(self):
        s = song(self.d / "s.wav", 0.5)
        for kw, why in (({"out": self.d / "x.mp3"}, "m4a"), ({"out": self.d / "x.m4a", "start": 60}, "只有 6.00 秒")):
            with self.assertRaisesRegex(MediaError, why):
                M.master(s, log=QUIET, **kw)
        with self.assertRaisesRegex(MediaError, "没有声音"):
            M.master(self.film(), self.d / "x.m4a", log=QUIET)
        self.assertEqual([p.name for p in self.d.iterdir() if ".tmp" in p.name], [])


class Replace(Temp):
    def test_picture_untouched_and_sound_in_place(self):
        """画面一个字节不重编，颜色标签还在；声音正好从 --start 起，和片子一样长。"""
        f, s = self.film(), song(self.d / "s.wav", 2.6)
        r = subprocess.run([sys.executable, M.__file__, str(f), str(s), "-o", "out/成片.mp4", "--start", "1.5", "--fade-out", "0.5"], cwd=self.d,
                           capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        out = self.d / "out/成片.mp4"
        packets = lambda p: ffmpeg("-i", p, "-map", "0:v", "-c", "copy", "-f", "h264", "-")  # noqa: E731
        self.assertEqual(packets(f), packets(out))
        v = stream(probe(out), "video")
        self.assertEqual((v["color_space"], v["color_primaries"], v["color_transfer"]), ("bt709",) * 3)
        self.assertLessEqual(abs(av_offset(str(out), str(s), 1.5, dur=3)), MAX_AV_SAMPLES)
        self.assertLessEqual(loudness(str(out))[1], -1.0)
        self.assertAlmostEqual(float(stream(probe(out), "audio")["duration"]), 4.0, delta=0.03)
        self.assertEqual([p.name for p in (self.d / "out").iterdir()], ["成片.mp4"])

    def test_film_starts_before_the_song(self):
        f, s = self.film(), song(self.d / "s.wav", 0.5)
        M.replace_audio(f, s, f, start=-1.0, log=QUIET)             # 写回自己
        a = decode_audio(f, 0, 9)
        self.assertLess(np.abs(a[:int(0.97 * SR)]).max(), 1e-3)
        self.assertLessEqual(abs(av_offset(str(f), str(s), 0, dur=2.5, lead=1.0)), MAX_AV_SAMPLES)
        self.assertEqual(video(f).count, 120)

    def test_short_song_is_padded(self):
        M.replace_audio(self.film(), song(self.d / "s.wav", 0.5, secs=2), self.d / "o.mp4", log=QUIET)
        a = decode_audio(self.d / "o.mp4", 0, 9)
        self.assertAlmostEqual(len(a) / SR, 4.0, delta=0.03)
        self.assertLess(np.abs(a[int(2.1 * SR):]).max(), 1e-3)


if __name__ == "__main__":
    unittest.main()
