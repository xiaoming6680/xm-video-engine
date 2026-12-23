"""检查脚本和 film.py 的单元测试（合成数据，不需要真视频）。在项目根目录：python -m unittest tools/qa/test_qa.py"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock
import wave
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from check_video import av_offset, flash_report, transitions, phone_band_db, hit_report  # noqa: E402
from frames import FFMPEG  # noqa: E402  （frames 顺带把 tools/ 加进了 sys.path）
from seams import anchor, find_events  # noqa: E402


def write_wav(path: Path, x: np.ndarray, sr: int = 48000):
    y = (np.clip(x, -1, 1) * 32767).astype(np.int16)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(y.tobytes())


class ProjectConfigTest(unittest.TestCase):
    """VIDEO_START 的几种写法：带类型标注、负数（片头卡在歌开始之前）、VIDEO_END 写 null。"""

    def test_forms(self):
        import tempfile
        sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
        from project_config import video_range, video_start
        cases = [
            ("export const VIDEO_START = 15.6;\nexport const VIDEO_END = 82;", (15.6, 82.0)),
            ("export const VIDEO_START: number = 15.6;\nexport const VIDEO_END: number | null = null;", (15.6, None)),
            ("export const VIDEO_START = -4.5;", (-4.5, None)),
            ("export const VIDEO_START_PAD = 3;\nexport const VIDEO_START = .5;", (0.5, None)),
        ]
        with tempfile.TemporaryDirectory() as d:
            cfg = Path(d) / "app" / "src" / "config.ts"
            cfg.parent.mkdir(parents=True)
            for text, want in cases:
                cfg.write_text(text, encoding="utf-8")
                self.assertEqual(video_range(Path(d)), want, text)
            self.assertEqual(video_start(Path(d) / "没有这个目录"), 0.0)


class FlashTest(unittest.TestCase):
    fps = 60

    def series(self, hz: float, lo: float, hi: float, secs: float = 3) -> np.ndarray:
        t = np.arange(int(secs * self.fps)) / self.fps
        return np.where(np.sin(2 * np.pi * hz * t) >= 0, hi, lo)

    def test_fast_flashes_fail(self):
        y = self.series(5, 0.05, 0.6)            # 5 次/秒的明暗交替
        self.assertGreaterEqual(len(transitions(y)), 25)
        bad = flash_report(np.stack([y] * 9, axis=1), self.fps)
        self.assertIn("中", bad)

    def test_slow_flashes_pass(self):
        y = self.series(1.5, 0.05, 0.6)          # 1.5 次/秒
        self.assertEqual(flash_report(np.stack([y] * 9, axis=1), self.fps), {})

    def test_small_or_bright_changes_pass(self):
        small = self.series(6, 0.30, 0.36)       # 变化 < 0.1
        bright = self.series(6, 0.85, 0.98)      # 暗端 > 0.8
        self.assertEqual(transitions(small), [])
        self.assertEqual(transitions(bright), [])

    def test_one_region_only(self):
        ys = np.full((180, 9), 0.3)
        ys[:, 0] = self.series(5, 0.05, 0.6)     # 只有左上角在闪：整帧平均看不出，分区看得出
        bad = flash_report(ys, self.fps)
        self.assertIn("左上", bad)
        self.assertNotIn("整帧", bad)


    def test_every_change_is_listed(self):
        """超限的地方列出是哪几帧、从多亮到多亮。"""
        from check_video import flash_detail
        ys = np.full((180, 9), 0.3)
        ys[60:120, 0] = np.where(np.arange(60) // 6 % 2, 0.05, 0.6)       # 第 60–119 帧，左上角每 6 帧翻一次
        out = flash_detail(ys, self.fps, 3)
        self.assertEqual(len([x for x in out if "起一秒" in x]), 1)
        self.assertRegex(out[0], r"^1\.\d\ds（第 \d+ 帧）起一秒：左上 [\d.]+ 次。左上：$")
        self.assertIn("  第 65→66 帧 变暗 0.60→0.05", "\n".join(flash_detail(ys, self.fps)))
        self.assertIn("还有", out[-1])


class FrameScanTest(unittest.TestCase):
    """framescan.py：一遍解码找出孤立跳帧、纯色帧、黑场。"""

    def film(self, change) -> Path:
        """2 秒 60 帧：有纹理的底慢慢移、一个白方块快速掠过；change(n, 画面) 再动手脚。"""
        import encode
        d = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, d, True)
        rng = np.random.default_rng(5)
        big = np.kron(rng.integers(40, 200, (12, 40, 3)), np.ones((18, 18, 1))).astype(np.uint8)
        with encode.writer(d / "v.mp4", (384, 216), 60, crf=14, preset="veryfast") as put:
            for n in range(120):
                im = big[:, n:n + 384].copy()
                im[90:120, (n * 25) % 384:(n * 25) % 384 + 30] = 250
                put(change(n, im))
        return d / "v.mp4"

    def test_one_bad_frame(self):
        from framescan import scan

        def change(n, im):
            if n == 40:
                im[:72] = 0                                               # 上面一条少画了一帧
            if n in (70, 71):
                im[:] = (0, 160, 0)                                       # 两帧全绿
            return im
        r = scan(self.film(change))
        self.assertEqual([j.frame for j in r.jumps], [40])
        self.assertEqual(set(r.jumps[0].where), {"左上", "上", "右上"})
        self.assertAlmostEqual(r.jumps[0].t, 40 / 60, places=3)
        self.assertEqual([(s.first, s.last, s.vivid) for s in r.solids], [(70, 71, True)])
        self.assertLess(abs(r.solids[0].rgb[1] - 160) + r.solids[0].rgb[0], 6)

    def test_strobe_cut_and_black_are_not_glitches(self):
        """一直频闪、普通硬切、有意的黑场都不算出错的帧；黑场照旧报。"""
        from framescan import scan

        def change(n, im):
            if 30 <= n < 50 and n % 2:
                im = 255 - im
            if n >= 80:
                im = im[::-1].copy()
            return im * 0 if 100 <= n < 110 else im
        r = scan(self.film(change))
        self.assertEqual(r.jumps, [])
        self.assertEqual([s.vivid for s in r.solids], [False])
        self.assertEqual([(round(a, 2), round(b, 2)) for a, b in r.black], [(1.67, 1.83)])

    def test_hints_do_not_fail_the_check(self):
        p = self.film(lambda n, im: im * 0 + np.uint8([200, 0, 0]) if n == 60 else im)
        r = subprocess.run([sys.executable, str(Path(__file__).parent / "check_video.py"), str(p)], cwd=p.parent, capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("1.000s 第 60 帧：整屏", r.stdout)
        self.assertRegex(r.stdout, r"\[\?\?\] 纯色帧：有颜色的 1 段\n      1\.000s 第 60 帧：#[bc]\w0")


class AVOffsetTest(unittest.TestCase):
    def test_offsets(self):
        sr = 48000
        rng = np.random.default_rng(1)
        x = rng.standard_normal(sr * 4) * 0.2
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            write_wav(d / "song.wav", x)
            write_wav(d / "late.wav", np.concatenate([np.zeros(960), x[:-960]]))
            self.assertEqual(av_offset(str(d / "late.wav"), str(d / "song.wav"), 0, dur=3), 960)
            # AAC in MP4: the encoder delay must be cancelled by the edit list (offset 0)
            subprocess.run([FFMPEG, "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=black:s=64x36:r=30:d=4", "-i", str(d / "song.wav"),
                            "-c:v", "libx264", "-c:a", "aac", "-b:a", "320k", "-shortest", str(d / "v.mp4")], check=True)
            self.assertLessEqual(abs(av_offset(str(d / "v.mp4"), str(d / "song.wav"), 0, dur=3)), 2)
            # a start offset: the video's audio is the song from 1.0 s
            write_wav(d / "cut.wav", x[sr:])
            self.assertEqual(av_offset(str(d / "cut.wav"), str(d / "song.wav"), 1.0, dur=2), 0)


class SeamTest(unittest.TestCase):
    def test_cut_found(self):
        rng = np.random.default_rng(2)
        a = (rng.random((90, 160)) * 255).astype(np.uint8)
        b = (255 - a // 2).astype(np.uint8)
        frames = np.stack([a] * 20 + [b] * 20)
        self.assertEqual(find_events(frames, 30), [(19, 19)])

    def test_pan_is_not_a_cut(self):
        rng = np.random.default_rng(3)
        big = (rng.random((90, 400)) * 255).astype(np.uint8)
        frames = np.stack([np.roll(big, -2 * k, axis=1)[:, :160] for k in range(40)])
        self.assertEqual(find_events(frames, 30), [])

    def test_anchor_follows_subject(self):
        img = np.full((90, 160, 3), 230, np.uint8)
        img[30:60, 100:130] = (220, 40, 40)      # 红块在右边
        x, y, s = anchor(img)
        self.assertAlmostEqual(x, 115 / 90, delta=0.05)
        self.assertAlmostEqual(y, 45 / 90, delta=0.05)


class PhoneHitTest(unittest.TestCase):
    def test_sub_heavy_hit_loses_on_a_phone(self):
        sr = 48000
        t = np.arange(8 * sr) / sr
        x = 0.01 * np.sin(2 * np.pi * 1000 * t)                                        # a quiet bed
        boom = (t >= 2) & (t < 2.3)
        x[boom] += 0.9 * np.sin(2 * np.pi * 55 * t[boom]) * np.exp(-(t[boom] - 2) * 8)  # loud, all sub
        note = (t >= 5) & (t < 5.3)
        x[note] += 0.3 * np.sin(2 * np.pi * 2000 * t[note])                            # quieter overall, mid band
        tt, db = phone_band_db(x, sr)
        (h1, _, p1), (h2, _, p2) = hit_report(tt, db, [2.05, 5.1])
        self.assertLess(p1, 95)        # the boom does not read on a phone
        self.assertGreaterEqual(p2, 95)


FILM_PY = Path(__file__).resolve().parents[1] / "film.py"


class FilmTest(unittest.TestCase):
    """film.py 的安全网：锁定段比对、偏移、拿掉收错的版本、plan 列出待确认的理解。在临时项目里真跑命令。"""

    def setUp(self):
        self.d = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.d, True)

    def film(self, *args, ok=True):
        r = subprocess.run([sys.executable, str(FILM_PY), *args], cwd=self.d, capture_output=True, text=True, encoding="utf-8",
                           env={**os.environ, "PYTHONUTF8": "1"})
        if ok:
            self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        return r.stdout + r.stderr

    def clip(self, name, box_x, song_from=None, dur=4):
        """白底上一个 30×30 的黑方块（画面主体很小，整帧平均差冲得很淡）；song_from 给了就配上歌从那一秒起的声音。"""
        cmd = [FFMPEG, "-v", "error", "-y", "-f", "lavfi", "-i", f"color=c=white:s=640x360:r=30:d={dur},drawbox=x={box_x}:y=160:w=30:h=30:color=black:t=fill"]
        if song_from is not None:
            cmd += ["-ss", str(song_from), "-t", str(dur), "-i", str(self.d / "audio/song.wav"), "-c:a", "aac", "-shortest"]
        subprocess.run(cmd + ["-c:v", "libx264", "-pix_fmt", "yuv420p", str(self.d / name)], check=True)
        return name

    def state(self):
        return json.loads((self.d / "film/film.json").read_text(encoding="utf-8"))

    def test_guard_sees_a_small_moved_subject(self):
        self.film("init", "--range", "0,4", "--at", "2")
        self.film("add", self.clip("a.mp4", 100))
        self.film("lock", "s01", "v1")
        out = self.film("add", self.clip("b.mp4", 400))           # the subject moved: whole-frame mean diff is only ~2
        self.assertIn("s01（锁定 v1）：最大块差", out)
        self.assertIn("动到了", out)
        out = self.film("add", self.clip("c.mp4", 100))           # the same picture again
        self.assertIn("没变", out)
        self.assertNotIn("动到了", out)

    def test_offset_from_config_then_from_sound(self):
        (self.d / "audio").mkdir()
        rng = np.random.default_rng(3)
        loop = np.tile(rng.standard_normal(48000), 8) * 0.15    # a one-second loop under fresh noise: off by a whole loop still correlates ~0.7
        write_wav(self.d / "audio/song.wav", loop + rng.standard_normal(48000 * 8) * 0.1)
        (self.d / "app/src").mkdir(parents=True)
        (self.d / "app/src/config.ts").write_text("export const VIDEO_START = 2;\nexport const VIDEO_END: number | null = 6;\n", encoding="utf-8")
        self.assertIn("范围按 app/src/config.ts", self.film("init", "--at", "4"))
        self.assertEqual(self.state()["range"], [2.0, 6.0])
        self.assertIn("对上了", self.film("add", self.clip("v1.mp4", 100, song_from=2)))   # VIDEO_START, confirmed by the sound
        self.assertIn("按声音对齐", self.film("add", self.clip("v7.mp4", 100, song_from=3)))  # VIDEO_START is wrong for this one
        vs = {v["id"]: v for v in self.state()["versions"]}
        self.assertEqual(sorted(vs), ["v1", "v7"])                                         # ids from the file names
        self.assertAlmostEqual(vs["v1"]["offset"], 2.0, places=2)
        self.assertAlmostEqual(vs["v7"]["offset"], 3.0, places=2)
        self.assertIn("对不上", self.film("add", self.clip("x.mp4", 100, song_from=3), "--offset", "2"))  # an explicit offset is kept, with a warning
        self.assertEqual(self.state()["versions"][-1]["id"], "v8")
        self.film("edit", "v8", "--offset", "3")
        self.assertEqual(self.state()["versions"][-1]["t0"], 3.0)

    def test_drop_keeps_locked_and_moves_files(self):
        self.film("init", "--range", "0,4", "--at", "2")
        self.film("add", self.clip("a.mp4", 100))
        self.film("add", self.clip("b.mp4", 400))
        self.film("lock", "s01", "v1")
        self.assertNotEqual(subprocess.run([sys.executable, str(FILM_PY), "drop", "v1"], cwd=self.d, capture_output=True).returncode, 0)
        self.film("pick", "s02", "v2")
        self.film("drop", "v2", ok=False)
        self.film("drop", "v2", "--force")
        s = self.state()
        self.assertEqual([v["id"] for v in s["versions"]], ["v1"])
        self.assertNotIn("pick", s["picks"]["s02"])
        self.assertTrue(list((self.d / "film/trash").glob("v2-*/v2.mp4")))
        self.film("add", self.clip("c.mp4", 100))
        self.assertEqual(self.state()["versions"][-1]["id"], "v3")                          # a dropped id is not reused

    def test_plan_lists_unconfirmed_plans(self):
        self.film("init", "--range", "0,4", "--at", "2")
        self.film("say", "s02", "我打算：换成远景")
        self.assertIn("「我打算」等确认：s02", self.film("plan"))
        self.assertIn("我打算（等确认）：我打算：换成远景", (self.d / "film/plan.md").read_text(encoding="utf-8"))


class SelfcheckTest(unittest.TestCase):
    """交付自检的判断：动作表、候选、独立评审、看片笔记（不跑渲染，只看它怎么认「做过没有」）。"""

    def setUp(self):
        import selfcheck
        self.sc = selfcheck
        self.d = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.d, True)
        self.old = (selfcheck.ROOT, selfcheck.OUT)
        self.addCleanup(lambda: setattr(selfcheck, "ROOT", self.old[0]) or setattr(selfcheck, "OUT", self.old[1]))
        selfcheck.ROOT, selfcheck.OUT = self.d, self.d / "out" / "qa"
        selfcheck.OUT.mkdir(parents=True)
        self.st = {"segments": [{"id": f"s0{i}", "t0": i * 4.0, "t1": i * 4.0 + 4} for i in range(3)],
                   "versions": [{"id": "v1", "t0": 0, "t1": 12}, {"id": "v2", "t0": 0, "t1": 4}], "picks": {}}

    def state(self, fn, *args):
        rep = self.sc.Report()
        fn(rep, *args)
        return rep.rows[-1][1], rep.rows[-1][2]

    def test_motion_table(self):
        self.assertEqual(self.state(self.sc.motion_table, self.st)[0], "没做")            # no TREATMENT.md
        (self.d / "docs").mkdir()
        head = "## 动作表\n\n说明\n\n| 段 | 时间 | 在动的 | 进出 | 重拍 | 缓动 | 候选 |\n|---|---|---|---|---|---|---|\n"
        row = "| s0{} | 0–4 | 字、线 | 弹入 | 第 1 拍 | 快出慢停 | 两个 |\n"
        (self.d / "docs/TREATMENT.md").write_text("# x\n\n" + head + row.format(1) + "| s02 |  |  |  |  |  |  |\n\n## 版本\n", encoding="utf-8")
        self.assertEqual(self.state(self.sc.motion_table, self.st)[0], "!!")              # one filled row (the empty one does not count), 3 segments
        (self.d / "docs/TREATMENT.md").write_text("# x\n\n" + head + "".join(row.format(i) for i in (1, 2, 3)), encoding="utf-8")
        self.assertEqual(self.state(self.sc.motion_table, self.st)[0], "OK")

    def test_cuts_on_the_beat_are_enough(self):
        """镜头表的片子没有另外登记动作：切点都在拍上就算过，不算问题。"""
        (self.d / "app/scripts").mkdir(parents=True)
        (self.d / "app/scripts/render.ts").write_text("", encoding="utf-8")
        cut, hit = {"t": 4, "name": "cut → a"}, {"t": 5, "name": "落下"}
        for cues, out, code, want, words in (([cut, cut], "", 0, "OK", "2 个切点、0 个登记的关键动作，都在拍上"), ([cut, hit], "5.0 beat +80ms !!", 1, "!!", "1 个离拍子超过一帧"), ([], "", 0, "OK", "没有可量的")):
            (self.sc.OUT / "cues.json").write_text(json.dumps({"cues": cues}), encoding="utf-8")
            with mock.patch.object(self.sc, "export", lambda *a: ""), mock.patch.object(self.sc, "run", lambda *a, code=code, out=out: (code, out)):
                s, note = self.state(self.sc.cues, True, self.d / "v.mp4")
            self.assertEqual(s, want)
            self.assertIn(words, note)

    def test_candidates(self):
        s, note = self.state(self.sc.candidates, self.st)
        self.assertEqual(s, "!!")                                                          # s01, s02 have one version: more than half
        self.assertIn("s01(1)", note)
        self.assertEqual(self.state(self.sc.candidates, None)[0], "没做")

    def test_review_and_notes_must_be_newer_than_the_film(self):
        video = self.d / "out" / "v.mp4"
        video.write_bytes(b"x")
        old = video.stat().st_mtime
        self.assertEqual(self.state(self.sc.review_done, video)[0], "没做")
        (self.sc.OUT / "评审.md").write_text("意见", encoding="utf-8")
        os.utime(self.sc.OUT / "评审.md", (old - 100, old - 100))
        self.assertEqual(self.state(self.sc.review_done, video)[0], "没做")                # older than the film: reviewed another cut
        os.utime(self.sc.OUT / "评审.md", (old + 100, old + 100))
        self.assertEqual(self.state(self.sc.review_done, video)[0], "OK")
        rep = self.sc.Report()
        img = self.sc.OUT / "v_sheet.jpg"
        img.write_bytes(b"x")
        rep.looks = [img, self.sc.OUT / "v_onion_1-2.jpg"]
        (self.sc.OUT / "v_onion_1-2.jpg").write_bytes(b"x")
        (self.sc.OUT / "看片笔记.md").write_text("v_sheet.jpg：第二段太空\n", encoding="utf-8")
        os.utime(self.sc.OUT / "看片笔记.md", (old + 100, old + 100))
        self.sc.notes(rep, video)
        self.assertEqual(rep.rows[-1][1], "没做")
        self.assertIn("v_onion_1-2.jpg", rep.rows[-1][2])                                  # the onion skin was not written about



class FramesTest(unittest.TestCase):
    """review.py frames：每一帧都进表、一秒一张，硬切能在帧差尖峰里找到。"""

    def test_every_frame_and_the_cut(self):
        d = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, d, True)
        # 2 s at 30 fps: white for 1.5 s, then black (a cut at frame 45)
        subprocess.run([FFMPEG, "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=white:s=320x180:r=30:d=1.5", "-f", "lavfi", "-i", "color=c=black:s=320x180:r=30:d=0.5",
                        "-filter_complex", "[0][1]concat=n=2:v=1", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(d / "v.mp4")], check=True)
        r = subprocess.run([sys.executable, str(Path(__file__).parent / "review.py"), "v.mp4", "frames"], cwd=d, capture_output=True, text=True,
                           encoding="utf-8", env={**os.environ, "PYTHONUTF8": "1"})
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        out = d / "out/qa/v_frames"
        self.assertEqual(sorted(x.name for x in out.glob("s_*.jpg")), ["s_0000.jpg", "s_0001.jpg"])
        cuts = json.loads((out / "cuts.json").read_text(encoding="utf-8"))
        self.assertEqual(cuts["frames"], 60)
        self.assertEqual(cuts["cuts"], [45])



class RhythmTest(unittest.TestCase):
    """review.py rhythm：一段 10 fps 的画面放成 30 fps（每张停 3 帧），停住的帧约三分之二、停顿都是 2 帧。"""

    def test_holds(self):
        d = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, d, True)
        subprocess.run([FFMPEG, "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=10:duration=3", "-vf", "fps=30",
                        "-c:v", "libx264", "-pix_fmt", "yuv420p", str(d / "v.mp4")], check=True)
        sys.path.insert(0, str(Path(__file__).parent))
        import review
        review.ROOT = d
        r = review.rhythm(d / "v.mp4")
        self.assertAlmostEqual(r["held"], 2 / 3, delta=0.05)
        self.assertEqual(set(r["holds"]), {2})

    def test_24_fps_is_not_counted_as_30(self):
        d = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, d, True)
        # 4 s at 24 fps, black and white swapping every half second: 7 cuts, nothing else moves
        subprocess.run([FFMPEG, "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=black:s=320x180:r=24:d=4", "-vf", "geq=lum='if(mod(floor(T*2),2),235,16)':cb=128:cr=128",
                        "-c:v", "libx264", "-pix_fmt", "yuv420p", str(d / "v.mp4")], check=True)
        import review
        r = review.rhythm(d / "v.mp4")
        self.assertAlmostEqual(r["seconds"], 95 / 24, delta=0.01)                         # not 95 / 30
        self.assertAlmostEqual(r["cuts_per_s"], 7 / (95 / 24), delta=0.02)


class SheetTest(unittest.TestCase):
    """review.py 的联系表：短片格子大、排得接近一屏，长片还是 16 格一行、一格 180 px。"""

    def test_grid(self):
        import review
        self.assertEqual(review.grid(400, 1920, 1080), (16, 180))
        for n in (1, 4, 20, 30, 120, 400, 900):
            for w, h in ((1920, 1080), (1080, 1920), (1440, 1080)):
                cols, cell = review.grid(n, w, h)
                rows = -(-n // cols)
                self.assertLessEqual(cols * (cell + 2), 3000)
                self.assertGreaterEqual(cell, 180)
                self.assertLess(cols * cell / (rows * cell * h / w), 3.7 if n < 20 else 2.6, (n, w, h))      # 不是一条细带
        self.assertEqual(review.grid(20, 1920, 1080, 180), (4, 180))

    def test_ten_second_film(self):
        d = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, d, True)
        subprocess.run([FFMPEG, "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=640x360:rate=30:duration=10", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(d / "v.mp4")], check=True)
        r = subprocess.run([sys.executable, str(Path(__file__).parent / "review.py"), "v.mp4"], cwd=d, capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        from frames import imread
        h, w = imread(d / "out/qa/v_sheet.jpg").shape[:2]
        self.assertGreater(h, 1000)
        self.assertGreater(w, 1800)


class OnionTest(unittest.TestCase):
    """review.py onion --mode max：一个小方块匀速横移，走过的路整条留下；--ref 把参考片同一段放在上面。"""

    def test_long_exposure(self):
        d = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, d, True)
        subprocess.run([FFMPEG, "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=black:s=640x360:r=30:d=1", "-f", "lavfi", "-i", "color=c=white:s=30x30:r=30:d=1",
                        "-filter_complex", "[0][1]overlay=x='100+n*12':y=160", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(d / "片.mp4")], check=True)
        r = subprocess.run([sys.executable, str(Path(__file__).parent / "review.py"), "片.mp4", "onion", "0", "0.9", "--mode", "max", "--ref", "片.mp4"], cwd=d,
                           capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        from frames import imread
        im = imread(d / "out/qa/片_max_0-0.9.jpg")[..., 1]
        self.assertEqual(im.shape, (540 * 2 + 4, 960))                                      # the reference above, ours below
        path = im[544 + int(175 * 1.5), int(120 * 1.5):int(430 * 1.5)]                        # steps of 12 px with a 30 px box: no gaps
        self.assertGreater(path.min(), 200)
        self.assertLess(im[544 + 60].max(), 40)


if __name__ == "__main__":
    unittest.main()
