"""tools/export_frames.py 的测试：在临时项目里真跑，画面是现写的小函数。

  python -m unittest tools/test_export_frames.py
"""
import json
import re
import subprocess
import sys
import tempfile
import textwrap
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import export_frames as E  # noqa: E402
from check_video import av_offset, loudness  # noqa: E402
from ffmpeg_path import probe, stream  # noqa: E402
from frames import frames_at, iter_frames, video  # noqa: E402
from test_master_audio import song  # noqa: E402

W, H = 64, 36
PICTURE = f"""
    import numpy as np
    import shade
    def frame(t, tint=0):
        im = np.zeros(({H}, {W}, 3), np.uint8)
        im[:] = (round(t * 30) * 4 % 256, shade.G, tint)
        return im
    class Film:
        def __init__(self, tint=0):
            self.tint = tint
        def setup(self):
            open('setups.txt', 'a').write('x')
        def frame(self, t):
            return frame(t, self.tint)
    """


class Export(unittest.TestCase):
    def setUp(self):
        t = tempfile.TemporaryDirectory(prefix="导出!")
        self.addCleanup(t.cleanup)
        self.d = Path(t.name)
        self.write("film/picture.py", PICTURE)
        self.write("film/shade.py", "G = 100")

    def write(self, name: str, text: str) -> None:
        p = self.d / name
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(textwrap.dedent(text), encoding="utf-8")

    def go(self, *args, ok=True, target="film/picture.py:frame") -> str:
        r = subprocess.run([sys.executable, E.__file__, target, "-o", "out/a.mp4", "--fps", "30", "--jobs", "2", "--chunk", "0.5", *args], cwd=self.d,
                           capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(r.returncode == 0, ok, r.stdout + r.stderr)
        return r.stdout + r.stderr

    def todo(self, out: str) -> int:
        return int(re.search(r"要渲 (\d+) 块", out)[1])

    def test_every_frame_once_in_order(self):
        self.assertEqual(self.todo(self.go("--to", "2")), 4)
        v = video(self.d / "out/a.mp4")
        self.assertEqual((v.count, v.fps, v.width, v.height), (60, 30, W, H))
        ims = list(iter_frames(v.path))
        for n, im in enumerate(ims):
            r, g, b = im[H // 2, W // 2]
            self.assertLess(max(abs(int(r) - n * 4), abs(int(g) - 100), int(b)), 4, n)
        s = stream(probe(v.path), "video")
        self.assertEqual((s["color_space"], s["color_primaries"], s["color_transfer"]), ("bt709",) * 3)

    def test_only_what_changed_is_rendered_again(self):
        self.go("--to", "2")
        self.assertEqual(self.todo(self.go("--to", "2")), 0)
        out = self.go("--to", "2", "--redo", "0.6:0.9")
        self.assertEqual(self.todo(out), 1)
        self.assertEqual(self.todo(self.go("--from", "0.5", "--to", "1.5")), 0)       # 中间一段用的是同一批块
        self.assertEqual(self.todo(self.go("--to", "2", "--scale", "0.5")), 4)        # 参数变了
        self.assertEqual(self.todo(self.go("--to", "2")), 0)                          # 原来那批还在
        self.write("film/shade.py", "G = 200")                                        # 间接用到的源码改了内容
        out = self.go("--to", "2")
        self.assertEqual(self.todo(out), 4)
        self.assertIn("shade.py 改过", out)
        self.assertGreater(frames_at(self.d / "out/a.mp4", [50])[0][..., 1].mean(), 190)
        (self.d / "film/shade.py").touch()                                            # 只碰了修改时间：不算
        self.assertEqual(self.todo(self.go("--to", "2")), 0)

    def test_other_files_can_be_watched(self):
        self.write("assets/a.json", "1")
        args = ("--to", "1", "--also", "assets/*.json")
        self.go(*args)
        self.assertEqual(self.todo(self.go(*args)), 0)
        self.write("assets/b.json", "2")
        self.assertEqual(self.todo(self.go(*args)), 2)
        self.assertIn("一个文件也没对上", self.go("--to", "1", "--also", "没有/*", ok=False))

    def test_a_class_is_set_up_once_per_process(self):
        self.go("--to", "2", "--set", "tint=120", target="film/picture.py:Film")
        self.assertLessEqual(len((self.d / "setups.txt").read_text()), 2)
        self.assertAlmostEqual(float(frames_at(self.d / "out/a.mp4", [10])[0][..., 2].mean()), 120, delta=4)

    def test_mistakes_are_explained_and_finished_chunks_survive(self):
        self.write("film/picture.py", PICTURE + """
    def late(t):
        if t > 1.2:
            raise ValueError('画坏了')
        return frame(t)
    def floats(t):
        return frame(t) / 255.0
    """)
        self.assertIn("画坏了", self.go("--to", "2", "--jobs", "1", ok=False, target="film/picture.py:late"))
        self.assertFalse((self.d / "out/a.mp4").exists())
        kept = list((self.d / "out/chunks").rglob("*.mp4"))
        self.assertEqual(sorted(p.name for p in kept), ["000000_000015.mp4", "000015_000030.mp4"])
        self.assertIn("要的是 uint8", self.go("--to", "1", ok=False, target="film/picture.py:floats"))
        self.assertIn("没有能调用的 nope", self.go("--to", "1", ok=False, target="film/picture.py:nope"))
        self.assertIn("找不到模块 nowhere", self.go("--to", "1", ok=False, target="nowhere:frame"))

    def test_a_lost_process_is_survived(self):
        """有个进程直接没了（显卡驱动重置时就是这样）：少开一个接着渲。"""
        self.write("film/picture.py", PICTURE + """
    def fragile(t):
        import os
        if t > 1.1 and not os.path.exists('died'):
            open('died', 'w').close()
            os._exit(3)
        return frame(t)
    """)
        self.assertIn("改用 1 个进程", self.go("--to", "2", target="film/picture.py:fragile"))
        self.assertEqual(video(self.d / "out/a.mp4").count, 60)

    def test_with_the_song(self):
        s = song(self.d / "歌.wav", 2.0)
        self.go("--from", "0.5", "--to", "3.5", "--song", "歌.wav", "--start", "1")
        out = str(self.d / "out/a.mp4")
        self.assertLessEqual(abs(av_offset(out, str(s), 1.5, dur=2.5)), 48)
        self.assertLessEqual(loudness(out)[1], -1.0)
        self.assertEqual(video(out).count, 90)

    def test_stills(self):
        self.go("--still", "0.5,1", "-o", "out/look.png")
        from frames import imread
        im = imread(self.d / "out/look.png")
        self.assertEqual(im.shape[:2], (H, W * 2 + 4))
        self.assertEqual(int(im[H - 2, W - 2, 2]), 60)

    def test_project_modules_named_like_ours(self):
        """项目自己的 film/、frames.py 和引擎的工具重名：用项目的。"""
        self.write("film/__init__.py", "")
        self.write("frames.py", "RED = 77")
        self.write("film/look.py", """
            import numpy as np
            import frames
            def frame(t):
                return np.full((36, 64, 3), frames.RED, np.uint8)
            """)
        self.go("--to", "0.5", target="film.look:frame")
        self.assertAlmostEqual(float(frames_at(self.d / "out/a.mp4", [3])[0].mean()), 77, delta=2)
        note = json.loads(next((self.d / "out/chunks").rglob("*.json")).read_text(encoding="utf-8"))
        self.assertEqual(sorted(Path(f).name for f in note["sources"]), ["__init__.py", "frames.py", "look.py"])

    def test_notes_list_project_sources_only(self):
        self.go("--to", "0.5")
        note = json.loads(next((self.d / "out/chunks").rglob("*.json")).read_text(encoding="utf-8"))
        self.assertEqual(sorted(Path(f).name for f in note["sources"]), ["picture.py", "shade.py"])


if __name__ == "__main__":
    unittest.main()
