"""把一张张画面写成带 BT.709 标签的 MP4。只管编码，export_frames.py、ref.py 共用。

  with encode.writer("out/x.mp4", (1920, 1080), 60, crf=16) as put:
      for im in ims:
          put(im)                      # (h, w, 3) uint8，默认 RGB；pix="bgr24" 就给 BGR（cv2 的顺序）

先写旁边的临时文件，全写完、ffmpeg 没报错才改成正式名字，中途断掉不会留下半截的片子。
颜色：RGB → yuv420p 按 BT.709 换算并写上标签（不写的话播放器按 BT.601 猜，颜色会偏）。
"""
import os
import subprocess
import sys
import tempfile
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from ffmpeg_path import AAC, FFMPEG, MediaError  # noqa: E402

TAGS = "setparams=range=limited:color_primaries=bt709:color_trc=bt709:colorspace=bt709"


def to_yuv(size: tuple[int, int] | None = None) -> str:
    """RGB → 带 BT.709 标签的 yuv420p 的滤镜；size 给了就同时缩放。"""
    wh = f"{size[0]}:{size[1]}:" if size else ""
    return f"scale={wh}flags={'area' if size else 'bicubic'}+accurate_rnd+full_chroma_int:out_color_matrix=bt709:out_range=tv,format=yuv420p,{TAGS}"


@contextmanager
def writer(out, size: tuple[int, int], fps: float, *, crf: float = 18, preset: str = "medium", pix: str = "rgb24",
           scale: tuple[int, int] | None = None, sound: np.ndarray | None = None) -> Iterator[Callable]:
    """开一路编码，返回写一帧的函数。size 是给进来的画面的 (宽, 高)，scale 是成片的（省略就不缩放）；
    sound：配上的声音，48 kHz、(n, 2) float32。"""
    out = Path(out)
    w, h = scale or size
    if w % 2 or h % 2:
        raise MediaError(f"成片的宽高要是偶数，不是 {w}×{h}")
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(f".{out.stem}.{os.getpid()}.tmp{out.suffix}")
    n = size[0] * size[1] * 3
    with tempfile.TemporaryDirectory() as d:
        cmd = [FFMPEG, "-hide_banner", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", pix, "-s", f"{size[0]}x{size[1]}", "-r", f"{fps:.6f}", "-i", "-"]
        if sound is not None:
            (Path(d) / "a.raw").write_bytes(sound.tobytes())
            cmd += ["-f", "f32le", "-ar", "48000", "-ac", "2", "-i", str(Path(d) / "a.raw"), *AAC, "-b:a", "192k"]
        cmd += ["-vf", to_yuv(scale), "-c:v", "libx264", "-crf", f"{crf:g}", "-g", f"{max(1, round(fps))}", "-preset", preset, "-movflags", "+faststart", str(tmp)]
        with open(Path(d) / "err.txt", "w+b") as err:
            p, gone = subprocess.Popen(cmd, stdin=subprocess.PIPE, stderr=err), None

            def put(im) -> None:
                buf = memoryview(im if isinstance(im, bytes) else np.ascontiguousarray(im)).cast("B")
                if len(buf) != n:
                    raise MediaError(f"这一帧有 {len(buf)} 字节，{size[0]}×{size[1]} 应该是 {n}：每一帧都要一样大、三个通道、uint8")
                p.stdin.write(buf)

            try:
                yield put
                p.stdin.close()
                p.wait(600)
            except OSError as e:                                # ffmpeg 中途退出，管道断了：原因在 err.txt
                gone = e
            finally:
                p.kill()
                code = p.wait()
                if code or gone or sys.exc_info()[0]:
                    tmp.unlink(missing_ok=True)
            if code or gone:
                err.seek(0)
                raise MediaError(f"合成失败：{err.read().decode('utf-8', 'replace').strip()[-400:] or gone}")
    os.replace(tmp, out)
