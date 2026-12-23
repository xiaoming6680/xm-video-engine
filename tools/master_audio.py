"""给成片换上原曲的声音：响度不动，只把真峰值（编码后波形实际冲到的最高点）压到 −1 dBTP 以下。画面原样拷贝，不重新编码。

  python tools/master_audio.py 成片.mp4 歌.flac -o out/final.mp4                # 整片；--start 省略时用 app/src/config.ts 的 VIDEO_START
  python tools/master_audio.py 成片.mp4 歌.flac -o out/final.mp4 --start 15.6 --fade-out 1.5
  python tools/master_audio.py 歌.flac -o out/歌.m4a [--start 30 --dur 20]      # 只处理声音，.m4a 或 .wav

--start 是成片第 0 秒对应歌的第几秒；负数就是片子先开始、歌晚几秒进来。歌比片子短，后面是静音；歌比片子长，截到片子一样长。
怎么压：先不加限幅编一遍，量真峰值；本来就不超的歌一点都不动。超了才加限幅（只碰最高的那几下），再编再量，直到不超。
AAC 编码会让峰值再涨一截，不同的歌、不同版本的 ffmpeg 涨得不一样，所以量的是编完以后的，不靠估（编码参数见 ffmpeg_path.py 的 AAC，涨得最少的一套）。
压到 −14 LUFS 那种「平台标准响度」不在这里做：B 站、抖音不统一响度，压低了会比别的视频小声。

Python 里：master_audio.replace_audio("无声.mp4", "歌.wav", "成片.mp4", start=15.6)；master_audio.master("歌.wav", "声音.m4a", start=0, dur=30)
"""
import argparse
import os
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent / "qa"))
from check_video import MAX_TP, loudness  # noqa: E402
from ffmpeg_path import AAC, MediaError, cli, duration, ffmpeg, probe, stream  # noqa: E402
from frames import video  # noqa: E402
from project_config import video_start  # noqa: E402

RATE = 48000
TRIES = 8                            # 限幅点最多往下收几次
SPARE = 0.3                          # 收过头这么多分贝就往回放一次：响度能多留一点是一点
CODECS = {".m4a": AAC, ".wav": ["-c:a", "pcm_s24le"]}


@dataclass
class Result:
    limit: float | None              # 限幅点（dB）；None 是没用限幅
    peak: float                      # 编完的真峰值（dBTP）
    lufs: float                      # 编完的响度
    plain: float                     # 不限幅时的响度：两个一减就是压掉了多少


def chain(start: float, dur: float, fade_in: float, fade_out: float, limit: float | None) -> str:
    """滤镜：截出要的一段 → 限幅（在 192 kHz 上做，采样点之间的峰也压得到）→ 补静音、淡入淡出。"""
    f = [f"atrim=start={max(0.0, start):.6f}", "asetpts=PTS-STARTPTS"]
    if limit is not None:
        f += ["aresample=192000", f"alimiter=limit={10 ** (limit / 20):.5f}:attack=2:release=60:level=false:latency=true"]
    f.append(f"aresample={RATE}")
    if start < 0:
        f.append(f"adelay={round(-start * RATE)}S:all=1")
    f.append(f"apad=whole_dur={dur:.6f}")
    if fade_in > 0:
        f.append(f"afade=t=in:st={max(0.0, -start):.6f}:d={fade_in:g}:curve=hsin")
    if fade_out > 0:
        f.append(f"afade=t=out:st={max(0.0, dur - fade_out):.6f}:d={fade_out:g}:curve=hsin")
    return ",".join(f)


def master(song, out, start: float = 0.0, dur: float | None = None, fade_in: float = 0.0, fade_out: float = 0.0,
           ceiling: float = MAX_TP, bitrate: str = "320k", log=print) -> Result:
    """歌的 [start, start + dur) 写成 out，真峰值不超过 ceiling。dur 省略是到歌结束。"""
    out = Path(out)
    codec = CODECS.get(out.suffix.lower())
    if not codec:
        raise MediaError(f"声音只写 .m4a 或 .wav，不写 {out.suffix or '没有后缀的文件'}")
    if not stream(probe(song), "audio"):
        raise MediaError(f"{song} 里没有声音")
    total = duration(song)
    dur = total - start if dur is None else dur
    if start >= total or dur <= 0:
        raise MediaError(f"歌只有 {total:.2f} 秒，从第 {start:g} 秒起没有声音可用")
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp, kept = (out.with_name(f".{out.stem}.{os.getpid()}.{k}{out.suffix}") for k in ("tmp", "ok"))

    def encode(limit: float | None) -> tuple[float, float]:
        # -map_metadata -1：歌的标签里常有整首歌词，不带进成片
        ffmpeg("-y", "-i", song, "-map", "0:a:0", "-map_metadata", "-1", "-af", chain(start, dur, fade_in, fade_out, limit), "-t", f"{dur:.6f}",
               *codec, *(["-b:a", bitrate] if codec is AAC else []), tmp)
        lufs, peak = loudness(str(tmp))
        log(f"{'不限幅' if limit is None else f'限幅 {limit:.1f} dB'}：编完真峰值 {peak:.1f} dBTP，响度 {lufs:.1f} LUFS")
        return lufs, peak

    try:
        limit, (lufs, peak) = None, encode(None)
        plain = lufs
        for _ in range(TRIES):
            if peak > ceiling:
                limit = ceiling - 0.3 if limit is None else limit - (peak - ceiling) - 0.1
                lufs, peak = encode(limit)
        if peak > ceiling:
            raise MediaError(f"限幅收了 {TRIES} 次，编完还是超过 {ceiling:g} dBTP：换一个版本的 ffmpeg，或者加大 --bitrate 再试")
        os.replace(tmp, kept)
        if limit is not None and peak < ceiling - SPARE:
            more = limit + (ceiling - peak) * 0.7
            again = encode(more)
            if again[1] <= ceiling and again[0] >= lufs:
                limit, (lufs, peak) = more, again
                os.replace(tmp, kept)
        os.replace(kept, out)
        return Result(limit, peak, lufs, plain)
    finally:
        for f in (tmp, kept):
            f.unlink(missing_ok=True)


def replace_audio(film, song, out, start: float = 0.0, fade_in: float = 0.0, fade_out: float = 0.0,
                  ceiling: float = MAX_TP, bitrate: str = "320k", log=print) -> Result:
    """film 的画面 + 处理好的 song → out。原来的声音丢掉。out 可以就是 film 自己（先写临时文件，写完才换）。"""
    out = Path(out)
    v = video(film)
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".master_", dir=out.parent) as d:
        voice, tmp = Path(d) / "a.m4a", Path(d) / f"v{out.suffix}"
        r = master(song, voice, start, v.end, fade_in, fade_out, ceiling, bitrate, log)
        ffmpeg("-y", "-i", film, "-i", voice, "-map", "0:v:0", "-map", "1:a:0", "-c", "copy", "-movflags", "+faststart", tmp)
        os.replace(tmp, out)
    return r


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("inputs", nargs="+", metavar="成片 歌", help="成片和歌；只给歌就只处理声音")
    ap.add_argument("-o", "--out", required=True, help="写到哪；只处理声音时写 .m4a 或 .wav")
    ap.add_argument("--start", type=float, help="成片第 0 秒是歌的第几秒（默认 config.ts 的 VIDEO_START，没有就是 0）")
    ap.add_argument("--dur", type=float, help="只处理声音时要多长（秒），默认到歌结束")
    ap.add_argument("--fade-in", type=float, default=0.0, help="开头几秒淡入")
    ap.add_argument("--fade-out", type=float, default=0.0, help="最后几秒淡出")
    ap.add_argument("--ceiling", type=float, default=MAX_TP, help="真峰值上限（dBTP），默认 −1")
    ap.add_argument("--bitrate", default="320k", help="AAC 码率")
    a = ap.parse_args()
    if len(a.inputs) > 2:
        ap.error("最多两个文件：成片 歌")
    opts = {"fade_in": a.fade_in, "fade_out": a.fade_out, "ceiling": a.ceiling, "bitrate": a.bitrate}
    if len(a.inputs) == 1:
        r = master(a.inputs[0], a.out, a.start or 0.0, a.dur, **opts)
    else:
        if a.dur is not None:
            ap.error("--dur 只在单独处理声音时用；配成片时总是和片子一样长")
        start = a.start
        if start is None:                                     # 导出按整帧对齐起点（render-par：round(VIDEO_START × fps) / fps），这里也对齐
            fps = video(a.inputs[0]).fps
            start = round(video_start(Path.cwd()) * fps) / fps
            print(f"从歌的第 {start:.3f} 秒开始配（--start 可以改）")
        r = replace_audio(*a.inputs, a.out, start, **opts)
    print(f"{Path(a.out).as_posix()}：真峰值 {r.peak:.1f} dBTP，响度 {r.lufs:.1f} LUFS" +
          ("，没有限幅" if r.limit is None else f"，限幅让响度变了 {r.lufs - r.plain:+.1f} LU"))


if __name__ == "__main__":
    cli(main)
