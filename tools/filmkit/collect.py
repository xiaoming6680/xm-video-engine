"""收一版进来：核对偏移、做代理、存代码快照、出缩略图。film.py 的 add、edit、target 用。"""
import datetime as dt
import os
import re
import subprocess
import sys
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from ffmpeg_path import FFMPEG, ffmpeg, key_times, probe, rate, stream  # noqa: E402
from project_config import video_range  # noqa: E402

from .store import CACHE, ROOT  # noqa: E402

# 代码快照不收这些（素材和成片太大，也不是「这一版怎么做出来的」）
SNAP_SKIP_DIRS = {"film", "out", "assets", "audio", "refs", "node_modules", ".git", "__pycache__", "models", "work", ".venv", "public", "vendor", "third_party"}
SNAP_SKIP_EXT = {".mp4", ".mkv", ".mov", ".webm", ".wav", ".flac", ".mp3", ".png", ".jpg", ".jpeg", ".exr", ".glb", ".blend", ".pt", ".onnx", ".pyc"}
SNAP_MAX_BYTES = 5_000_000


def media(path):
    """时长、宽高、帧率；只有声音的文件宽高是 0。"""
    info = probe(path)
    v = stream(info, "video")
    return {"dur": float(info["format"].get("duration") or 0), "w": v["width"] if v else 0, "h": v["height"] if v else 0, "fps": rate(v["r_frame_rate"]) if v else 60.0}


def config_range():
    """app/src/config.ts 的 VIDEO_START、VIDEO_END（视频在歌里的起止）；没有 app 或没写返回 None。"""
    return video_range(ROOT)


def pcm(path, sr):
    import numpy as np
    r = subprocess.run([FFMPEG, "-hide_banner", "-loglevel", "error", "-i", str(path), "-vn", "-ac", "1", "-ar", str(sr), "-f", "f32le", "-"], capture_output=True)
    if r.returncode or len(r.stdout) < 4 * sr:
        return None
    return np.frombuffer(r.stdout, dtype=np.float32).astype(np.float64)


def sound_offset(video, song, declared, sr=8000):
    """拿视频自己的声音在歌里找位置：视频第 0 秒对应歌的第几秒。
    返回 (测到的偏移, 那里的相关, declared 处 ±20 ms 内的相关)；视频没声音或太短返回 None。
    相关是归一化互相关（-1–1），同一首歌的混音一般 0.8 以上；只叠了音效也还有 0.5 以上。"""
    import numpy as np
    v, s = pcm(video, sr), pcm(song, sr)
    if v is None or s is None:
        return None
    # 从视频里第一段有声音的地方取 15 秒（片头卡片常是静音）
    k = sr // 10
    env = np.convolve(np.abs(v), np.ones(k) / k, mode="same")
    loud = np.flatnonzero(env > 0.1 * env.max()) if env.max() > 1e-4 else []
    if not len(loud):
        return None
    i0 = int(loud[0])
    L = min(len(v) - i0, 15 * sr, len(s))
    if L < sr:
        return None
    c = v[i0:i0 + L] - v[i0:i0 + L].mean()
    n = 1 << int(np.ceil(np.log2(len(s) + L)))
    num = np.fft.irfft(np.fft.rfft(s, n) * np.conj(np.fft.rfft(c, n)), n)[:len(s) - L + 1]
    c1, c2 = np.concatenate([[0.0], np.cumsum(s)]), np.concatenate([[0.0], np.cumsum(s * s)])
    var = (c2[L:] - c2[:-L]) - (c1[L:] - c1[:-L]) ** 2 / L
    r = num / (np.sqrt(np.maximum(var, 1e-12)) * np.sqrt((c * c).sum()) + 1e-12)
    p = int(np.argmax(r))
    d = int(round((i0 / sr + declared) * sr))
    w = int(0.02 * sr)
    r_decl = float(r[max(d - w, 0):min(d + w + 1, len(r))].max()) if -w <= d < len(r) + w else None
    return round(p / sr - i0 / sr, 3), float(r[p]), r_decl


KEY_GAP, MAX_H = 1.2, 1080            # 关键帧最多隔几秒、画面短边最多多少，才算能直接放


def playable(src) -> bool:
    """浏览器能直接放、拖着也跟手：mp4 里的 H.264，8 位 4:2:0，不超过 1080p，关键帧够密。引擎出的片子都是。"""
    info = probe(src)
    v, a = stream(info, "video"), stream(info, "audio")
    if not v or v.get("codec_name") != "h264" or v.get("pix_fmt") != "yuv420p" or min(v["width"], v["height"]) > MAX_H or (a and a.get("codec_name") != "aac"):
        return False
    keys = key_times(src)
    end = float(info["format"].get("duration") or 0)
    return bool(keys) and max(b - a for a, b in zip([0.0, *sorted(keys)], [*sorted(keys), end])) <= KEY_GAP


def make_proxy(src, dst, a0=None, a1=None) -> bool:
    """审片页放的那一份。原片浏览器能直接放，就只换个封装，一秒做完、画质一模一样，返回 True；
    不能的（别处来的片子、4K、关键帧太稀）转成 1080p 以内、半秒一个关键帧，暗部多给点码率，免得把压缩的方块当成片子的毛病。成片始终从原文件出。"""
    dst.parent.mkdir(parents=True, exist_ok=True)
    if a0 is None and a1 is None and playable(src):
        ffmpeg("-y", "-i", src, "-map", "0:v:0", "-map", "0:a:0?", "-c", "copy", "-movflags", "+faststart", dst)
        return True
    info = media(src)
    side = min(MAX_H, info["w"], info["h"]) // 2 * 2
    cut = [*(["-ss", f"{a0:.3f}"] if a0 is not None else []), *(["-to", f"{a1:.3f}"] if a1 is not None else [])]
    ffmpeg("-y", *cut, "-i", src, "-vf", f"scale=-2:{side}:flags=lanczos" if info["w"] >= info["h"] else f"scale={side}:-2:flags=lanczos", "-c:v", "libx264", "-preset", "veryfast", "-crf", "19",
           "-x264-params", "aq-mode=3", "-g", f"{max(1, round(info['fps'] / 2))}", "-pix_fmt", "yuv420p", "-af", "loudnorm=I=-16:TP=-1.5:LRA=14", "-ar", "48000", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", dst)
    return False


def snapshot(zpath, made=None):
    """这一版的代码：之后要退回到它，从这里解出来。不依赖 git，也不需要提交。
    素材（assets/）太大不收，只把清单（路径、大小、修改时间）写进 _assets.tsv，退回时知道当时有哪些素材。
    made 是视频文件的修改时间：快照在 add 时拍，比视频新的代码文件会被列出来（快照里是改过的样子，不一定能重现这条视频）。"""
    zpath.parent.mkdir(parents=True, exist_ok=True)
    n, newer = 0, []
    with zipfile.ZipFile(zpath, "w", zipfile.ZIP_DEFLATED) as z:
        for dp, dns, fns in os.walk(ROOT):
            dns[:] = [d for d in dns if d not in SNAP_SKIP_DIRS and not d.startswith(".venv")]
            for fn in fns:
                p = Path(dp) / fn
                if p.suffix.lower() in SNAP_SKIP_EXT:
                    continue
                try:
                    st = p.stat()
                    if st.st_size > SNAP_MAX_BYTES:
                        continue
                    z.write(p, p.relative_to(ROOT).as_posix())
                    n += 1
                    if made is not None and st.st_mtime > made + 2:
                        newer.append(p.relative_to(ROOT).as_posix())
                except OSError:
                    pass
        assets = ROOT / "assets"
        if assets.is_dir():
            rows = []
            for p in sorted(assets.rglob("*")):
                if p.is_file():
                    st = p.stat()
                    rows.append(f"{p.relative_to(ROOT).as_posix()}\t{st.st_size}\t{dt.datetime.fromtimestamp(st.st_mtime).isoformat(timespec='seconds')}")
            z.writestr("_assets.tsv", "路径\t字节\t修改时间\n" + "\n".join(rows) + "\n")
    return n, newer


def new_id(s, src):
    """文件名本身是 v12、v3b 这样的就用它；否则接着最大的 v 号往下编（删掉的版本号不再用）。"""
    stem = Path(src).stem
    if re.fullmatch(r"v\d+[\w.-]*", stem):
        if all(x["id"] != stem for x in s["versions"]):
            return stem
        print(f"{stem} 已经有了，这一版另编号")
    nums = [int(m[1]) for x in s["versions"] + s.get("dropped", []) if (m := re.fullmatch(r"v(\d+)", x["id"]))]
    return f"v{max(nums, default=0) + 1}"


def pick_offset(s, src, given):
    """视频第 0 秒对应歌的第几秒：--offset > config.ts 的 VIDEO_START > 0；有声音就拿声音核对一遍。"""
    cs, _ = config_range()
    off, how = (given, "--offset") if given is not None else ((cs, "app/src/config.ts 的 VIDEO_START") if cs is not None else (0.0, "默认 0"))
    song = ROOT / s["song"] if s.get("song") else None
    if not (song and song.exists()):
        print(f"偏移 {off:g} 秒（{how}）。film.json 里没有歌（init --song），没法拿声音核对")
        return off
    m = sound_offset(src, song, off)
    if m is None:
        print(f"偏移 {off:g} 秒（{how}）。这一版没有声音，没法核对；不对用 film.py edit 版本 --offset 改")
        return off
    best, r_best, r_decl = m
    # 歌有重复的小节、循环段落时，错开整小节也能有 0.7 的相关；所以要和最吻合的位置比，不能只看够不够高
    if abs(best - off) <= 0.034 or (r_decl is not None and r_decl >= 0.5 and r_decl >= r_best - 0.05):
        print(f"偏移 {off:g} 秒（{how}），和声音对上了（相关 {r_decl if r_decl is not None else r_best:.2f}）")
        return off
    if r_best < 0.5:
        print(f"偏移 {off:g} 秒（{how}）。声音和歌对不上（最好处相关 {r_best:.2f}，可能只有音效或不是这首歌），没法核对")
        return off
    if given is None:
        print(f"偏移：{how} 是 {off:g} 秒，但声音对不上；按声音对齐，视频第 0 秒是歌的 {best:g} 秒（相关 {r_best:.2f}）。不对用 film.py edit 版本 --offset 改")
        return best
    print(f"注意：--offset {off:g} 和视频的声音对不上（那里相关 {r_decl if r_decl is not None else 0:.2f}，歌有重复段落时错位也会有点相关）。"
          f"声音像是从歌的 {best:g} 秒开始（相关 {r_best:.2f}）。确认后用 film.py edit 版本 --offset {best:g} 改")
    return off

# ---------------------------------------------------------------- 缩略图
STRIP_COLS, STRIP_W = 15, 192       # 一秒一格，一行 15 格，每格宽 192


def strip(v: dict) -> Path:
    """这一版每秒一格的缩略图，拼成一张：时间轴上的小图和指着看的预览都从它里面取。做过就直接用。"""
    out = CACHE / f"{v['id']}.strip.jpg"
    if not out.exists():
        CACHE.mkdir(parents=True, exist_ok=True)
        rows = int(v["t1"] - v["t0"]) // STRIP_COLS + 1
        tmp = out.with_suffix(".tmp.jpg")
        # 每秒至少一个关键帧，只解关键帧就够，三分钟的片子不到一秒
        ffmpeg("-y", "-skip_frame", "nokey", "-i", ROOT / v["file"], "-an", "-vf", f"fps=1:round=down,scale={STRIP_W}:-2,tile={STRIP_COLS}x{rows}", "-frames:v", "1", "-q:v", "4", tmp)
        os.replace(tmp, out)
    return out
