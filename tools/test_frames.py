"""qa/frames.py 的测试：帧号、颜色、中文路径。用 ffmpeg 现做的编号片和色块片，不需要真视频。

  python -m unittest tools/test_frames.py
"""
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent / "qa"))
import frames as F  # noqa: E402
from frames import MediaError, ffmpeg  # noqa: E402

W, H, N = 320, 64, 160
COLORS = [(200, 20, 30), (224, 172, 140), (30, 60, 200), (40, 170, 60)]
X264 = ["-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "veryfast", "-crf", "10", "-bf", "3", "-g", "48"]


def numbered(out: Path, rate: str = "24", n: int = N, extra=()) -> Path:
    """编号片：第 k 帧用 8 条竖带写 k 的二进制。"""
    raw = np.zeros((n, H, W), np.uint8)
    for k in range(n):
        for b in range(8):
            if k >> b & 1:
                raw[k, :, b * 40 + 4:(b + 1) * 40 - 4] = 235
    ffmpeg("-y", "-f", "rawvideo", "-pix_fmt", "gray", "-s", f"{W}x{H}", "-r", rate, "-i", "-", *extra, *X264, out, stdin=raw.tobytes())
    return out


def number(im: np.ndarray) -> int:
    a = im if im.ndim == 2 else im.mean(axis=2)
    h, w = a.shape
    return sum(int(a[h // 2, int((b + 0.5) * w / 8)] > 128) << b for b in range(8))


def bars(out: Path, w: int, h: int, matrix: str, tag: str) -> Path:
    """四块颜色并排的一秒视频；tag="unknown" 就是没写色彩标签。"""
    im = np.zeros((h, w, 3), np.uint8)
    for i, c in enumerate(COLORS):
        im[:, i * w // 4:(i + 1) * w // 4] = c
    ffmpeg("-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{w}x{h}", "-r", "24", "-i", "-", "-vf",
           f"scale=in_range=full:out_range=tv:out_color_matrix={matrix},format=yuv420p,setparams=color_primaries={tag}:color_trc={tag}:colorspace={tag}",
           "-c:v", "libx264", "-preset", "veryfast", "-crf", "6", out, stdin=im.tobytes() * 12)
    return out


def worst(im: np.ndarray) -> int:
    """四块颜色和真值差得最多的一个通道差多少。"""
    h, w = im.shape[:2]
    return max(abs(int(im[h // 2, i * w // 4 + w // 8, c]) - COLORS[i][c]) for i in range(4) for c in range(3))


class Temp(unittest.TestCase):
    def setUp(self):
        self.d = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.d, True)


class FrameNumberTest(Temp):
    def check(self, p: Path, want=lambda n: n):
        for n in (0, 1, 47, 48, 97):
            self.assertEqual(number(F.frame_at(p, n, fmt="gray")), want(n), f"{p.name} 第 {n} 帧")

    def test_constant_rates(self):
        for rate in ("24", "24000/1001", "30", "60"):
            self.check(numbered(self.d / f"n{rate.replace('/', '_')}.mp4", rate))

    def test_containers(self):
        a = numbered(self.d / "a.mp4", "24000/1001")
        for ext in ("mkv", "ts", "avi"):                     # TS、AVI 不能直接跳：跳过去会错位
            ffmpeg("-y", "-i", a, *(["-c", "copy"] if ext != "avi" else ["-c:v", "libx264", "-bf", "0", "-crf", "10"]), self.d / f"a.{ext}")
            self.check(self.d / f"a.{ext}")

    def test_picture_starts_after_the_sound(self):
        a, late = numbered(self.d / "a.mp4"), self.d / "late.mp4"
        ffmpeg("-y", "-f", "lavfi", "-i", "sine=d=8:r=48000", "-itsoffset", "0.25", "-i", a, "-map", "1:v", "-map", "0:a", "-c:v", "copy", "-c:a", "aac", late)
        self.check(late)
        v = F.video(late)
        self.assertAlmostEqual(v.start, 0.25, places=3)
        self.assertEqual((v.index(0.1), v.index(1.25)), (0, 24))

    def test_dropped_frames(self):
        a, b, gone = numbered(self.d / "a.mp4"), self.d / "drop.mp4", (50, 51, 90)
        ffmpeg("-y", "-i", a, "-vf", "select='not(" + "+".join(f"eq(n,{k})" for k in gone) + ")'", "-fps_mode", "vfr", *X264, b)
        left = [k for k in range(N) if k not in gone]
        self.check(b, lambda n: left[n])
        v = F.video(b)
        self.assertEqual(number(F.frame_at(b, v.index(52 / 24), fmt="gray")), 52)      # 按时间找，丢了帧也对得上
        self.assertEqual(number(F.frame_at(b, v.index(51 / 24), fmt="gray")), 49)      # 丢掉的那一刻屏幕上还是前一帧

    def test_index_is_what_the_screen_shows(self):
        v = F.video(numbered(self.d / "a.mp4"))
        for t in (0.0, 1.0, 1.005, 1.02, 2.51, 3.337):
            self.assertEqual(v.index(t), int(t * 24 + 1e-9), t)
        for n in range(N):                                    # 抄下来的三位小数再换回来还是同一帧
            self.assertEqual(v.index(round(v.time(n), 3)), n)

    def test_runs_and_batches(self):
        p = numbered(self.d / "a.mp4")
        self.assertEqual([number(x) for x in F.iter_frames(p, 45, 52, fmt="gray")], list(range(45, 52)))
        self.assertEqual(sum(1 for _ in F.iter_frames(p, size=(80, 16), fmt="gray")), N)
        self.assertEqual([number(x) for x in F.frames_at(p, [130, 3, 4, 3], fmt="gray")], [130, 3, 4, 3])
        with self.assertRaisesRegex(MediaError, "没有第 900 帧"):
            F.frame_at(p, 900)
        g = F.iter_frames(p, fmt="gray")                       # 只看一帧就停：ffmpeg 要跟着退出
        next(g)
        g.close()

    def test_decode_looks_at_the_screen(self):
        p = numbered(self.d / "a.mp4")
        a = [number(x) for x in F.decode(p, 1.0, 8 / 30, 30, (W, H))]
        self.assertEqual(a, [int((1 + k / 30) * 24 + 1e-6) for k in range(8)])                 # 24 帧按 30 帧看：有一帧看到两次，不跳帧
        self.assertEqual([number(x) for x in F.decode(p, 1.0, 0.25, None, (W, H))], list(range(24, 30)))   # 片子自己的每一帧
        self.assertEqual(len(F.decode(p, N / 24 - 0.1, 5.0, 30, (W, H))), 3)                   # 片尾之后没有
        self.assertEqual(F.decode(p, 100, 1).shape, (0, 180, 320))


class ColorTest(Temp):
    def test_tagged_and_untagged(self):
        for w, h, m, tag in ((1280, 720, "bt709", "bt709"), (1280, 720, "bt709", "unknown"), (720, 1280, "bt709", "unknown"),
                             (640, 360, "bt601", "unknown"), (640, 360, "bt601", "smpte170m"), (1280, 720, "bt601", "smpte170m")):
            p = bars(self.d / f"{w}_{m}_{tag}.mp4", w, h, m, tag)
            what = f"{w}×{h} {m} 标签 {tag}"
            self.assertLessEqual(worst(F.frame_at(p, 3)), 4, what)
            self.assertLessEqual(worst(F.frame_at(p, 3, (w // 4, h // 4))), 4, what + " 缩小")
            self.assertLessEqual(worst(F.frame_at(p, 3, fmt="bgr24")[..., ::-1]), 4, what + " BGR")
            y = F.frame_at(p, 3, fmt="gray")
            for i, (r, g, b) in enumerate(COLORS):                 # 亮度口径不随标签变
                self.assertAlmostEqual(int(y[h // 2, i * w // 4 + w // 8]), 0.2126 * r + 0.7152 * g + 0.0722 * b, delta=3, msg=what)
            for png in (False, True):                              # 存成图片再读，颜色也不变
                d = self.d / f"{p.stem}_{png}"
                self.assertEqual(F.extract(p, d, 2, 5, png=png), 3)
                im = np.asarray(Image.open(d / f"00001.{'png' if png else 'jpg'}").convert("RGB"))
                self.assertLessEqual(worst(im), 5, f"{what} 存成 {'PNG' if png else 'JPG'}")

    def test_chinese_path_and_images(self):
        d = self.d / "中文 目录!"
        d.mkdir()
        p = bars(d / "片 子！.mp4", 640, 360, "bt601", "unknown")
        self.assertLessEqual(worst(F.frame_at(p, 0)), 4)
        self.assertEqual(F.extract(p, d / "帧 100%", 0, 2), 2)
        im = F.imread(d / "帧 100%" / "00000.jpg")
        self.assertLessEqual(worst(im[..., ::-1]), 5)
        self.assertLessEqual(worst(F.imread(F.imwrite(d / "新建" / "写！.png", im))[..., ::-1]), 5)
        for bad in (d / "没有.png", p):
            with self.assertRaises(MediaError):
                F.imread(bad)
        with self.assertRaisesRegex(MediaError, "没有这个文件"):
            F.video(d / "没有.mp4")
        (d / "坏.mp4").write_bytes(b"not a video")
        with self.assertRaisesRegex(MediaError, "读不了"):
            F.video(d / "坏.mp4")


if __name__ == "__main__":
    unittest.main()
