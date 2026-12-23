"""成片技术检查：真峰值（防爆音）、空帧、闪光（3×3 分区）、孤立跳帧、纯色帧、音画偏移、色彩标签。
docs/检查和评审.md「技术」。响度不设目标、不判对错（B 站、抖音不统一响度，压到 −14 LUFS 会比别的视频小），只列出来参考。

用法：
  python tools/qa/check_video.py out/final.mp4 [--song audio/song.wav --start 0] [--douyin out/wip/douyin_test.mp4] [--hits 12.4,31.0] [--no-flash] [--flash-all]

- 闪光（默认就查，--no-flash 跳过）：画面分 3×3 区，每区按线性相对亮度 Y 找相反方向的成对变化（一次变化 ≥ 0.1，
  暗的一端 < 0.8，约等于 200 nit 显示器上 20 cd/m²、暗端 < 160 cd/m²），任一区任意 1 秒内超过 3 次闪烁（7 次变化）就列出来。超了要告诉做片的人，由他定要不要改画面、加警告卡。
  整帧平均亮度只看得见大面积同时闪；局部大闪（半边画面一亮一暗）要分区才看得出。
  超了就逐次列出来：哪几个区、第几帧到第几帧、从多亮变到多亮，照着去改。一处最多列十次变化，--flash-all 全列
- 孤立跳帧：只有一帧和前后都不一样、前后两帧自己又很像，多半是那一帧渲错了（少画一层、素材没读到）。有意做的单帧闪也会列出来，看一眼就行
- 纯色帧：整屏只有一种颜色。绿、暗红、纯黄这类有颜色的多半是渲染失败；黑、白、灰常是有意的，只报有几段
- 音画偏移：成片音轨和原曲（--song，从 --start 起）做互相关，差几个采样。AAC 编码有 1024–2048 采样的起始延迟，
  靠 MP4 的 edit list 抵消；混流丢了它，声音会整体晚 20–40 ms。默认用项目的 audio/song.wav 和 src/config.ts 的 VIDEO_START
- --douyin 另外按抖音常见码率（1080p 约 6 Mbps）重编码一份，用来肉眼看暗部色带和糊块
- --hits（成片秒）：重击（drop、撞击、高潮那一下）在手机外放上是不是全片最响的几下之一。手机喇叭只放得出约 350 Hz–9 kHz，
  能量全在低频的重击在手机上会输给一个密集的高音；按这个频段每 200 ms 一窗量响度，报每个重击在全片的排名百分位。
  只是提示，不影响退出码（MV 的混音是歌本身的；自己加音效的片子按它调）。做法参考 mg-styles-15 的 hitmax.py（MIT）
色彩标签、真峰值、音画偏移、空帧任何一项不过时退出码为 1（闪光、跳帧、纯色帧、重击只是提示）。片头有卡片时加 --lead 秒数，否则音画偏移会误报。
"""
import argparse
import re
import subprocess
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from ffmpeg_path import FFMPEG, FFPROBE, MediaError, cli, probe, stream  # noqa: E402, F401（FFPROBE 给 import 这个模块的脚本用）
from frames import iter_frames, video  # noqa: E402
from framescan import REGION, Scan, luma_of, scan  # noqa: E402
from project_config import video_start  # noqa: E402

MAX_TP = -1.0                         # 真峰值上限（dBTP）：再高 AAC 编码后会爆音
MAX_FLASH_PER_S = 3
FLASH_DY, FLASH_DARK = 0.1, 0.8      # 一次变化的亮度差、暗端上限（线性相对亮度）
MAX_AV_SAMPLES = 48                   # 音画偏移容差：1 ms（48 kHz）


def run(args: list[str]) -> str:
    p = subprocess.run(args, capture_output=True, text=True, encoding="utf-8", errors="replace")
    return p.stdout + p.stderr


def loudness(path: str) -> tuple[float, float]:
    out = run([FFMPEG, "-hide_banner", "-nostats", "-i", path, "-map", "0:a:0", "-af", "ebur128=peak=true", "-f", "null", "-"])
    tail = out[out.rfind("Summary:"):]
    i = float(re.search(r"I:\s*(-?[\d.]+) LUFS", tail).group(1))
    tp = float(re.search(r"Peak:\s*(-?[\d.]+) dBFS", tail).group(1))
    return i, tp


# ---------------------------------------------------------------- 闪光
def region_luma(path: str, gw: int = 3, gh: int = 3) -> tuple[np.ndarray, float]:
    """每帧每区的平均线性相对亮度 (n, gh*gw)，和帧率。"""
    return np.stack([luma_of(f, gw, gh) for f in iter_frames(path, size=(32 * gw, 18 * gh))]), video(path).fps


def transitions(y: np.ndarray, dy: float = FLASH_DY, dark: float = FLASH_DARK) -> list[int]:
    """每一次变化的结束帧号（算法见 changes）。"""
    return [b for _, b in changes(y, dy, dark)]


def changes(y: np.ndarray, dy: float = FLASH_DY, dark: float = FLASH_DARK) -> list[tuple[int, int]]:
    """亮度曲线的折返点（zigzag：反向超过 dy 才算一次折返）之间，变化 ≥ dy 且暗端 < dark 的每一次变化：(从第几帧, 到第几帧)。"""
    piv, trend, lo, hi, ext = [], 0, 0, 0, 0
    for i in range(1, len(y)):
        if trend == 0:
            if y[i] > y[hi]:
                hi = i
            if y[i] < y[lo]:
                lo = i
            if y[hi] - y[lo] >= dy:
                piv.append(min(lo, hi))
                trend, ext = (1, hi) if hi > lo else (-1, lo)
        elif trend == 1:
            if y[i] > y[ext]:
                ext = i
            elif y[ext] - y[i] >= dy:
                piv.append(ext)
                trend, ext = -1, i
        else:
            if y[i] < y[ext]:
                ext = i
            elif y[i] - y[ext] >= dy:
                piv.append(ext)
                trend, ext = 1, i
    if trend:
        piv.append(ext)
    return [(a, b) for a, b in zip(piv, piv[1:]) if abs(y[b] - y[a]) >= dy and min(y[a], y[b]) < dark]


def flash_report(ys: np.ndarray, fps: float) -> dict[str, list[tuple[float, float]]]:
    """每区（和整帧）任意 1 秒窗口里的闪烁次数（= 变化次数 / 2）超过上限的时刻：{区名: [(秒, 次数)]}。"""
    bad: dict[str, list[tuple[float, float]]] = {}
    cols = [(REGION[k], ys[:, k]) for k in range(ys.shape[1])] + [("整帧", ys.mean(axis=1))]
    win = int(round(fps))
    for name, y in cols:
        tr = np.array(transitions(y))
        if len(tr) < 2 * MAX_FLASH_PER_S + 1:
            continue
        hits = []
        for j in range(len(tr)):
            n = int(((tr >= tr[j]) & (tr < tr[j] + win)).sum())
            if n / 2 > MAX_FLASH_PER_S:
                hits.append((tr[j] / fps, n / 2))
        if hits:
            merged = [hits[0]]
            for t, n in hits[1:]:
                if t - merged[-1][0] < 1:
                    merged[-1] = (merged[-1][0], max(merged[-1][1], n))
                else:
                    merged.append((t, n))
            bad[name] = merged
    return bad


def flash_detail(ys: np.ndarray, fps: float, most: int = 10) -> list[str]:
    """超限的地方逐次列出来。同一秒里几个区一起超的并成一处，变化照最厉害的那个区列。"""
    cols = {**{REGION[k]: ys[:, k] for k in range(ys.shape[1])}, "整帧": ys.mean(axis=1)}
    spots: list[list] = []                                         # [起（秒）, {区: 次数}]
    for t, name, n in sorted((t, name, n) for name, hits in flash_report(ys, fps).items() for t, n in hits):
        if spots and t < spots[-1][0] + 1:
            spots[-1][1][name] = max(n, spots[-1][1].get(name, 0))
        else:
            spots.append([t, {name: n}])
    out = []
    for t, who in spots:
        worst = max(who, key=lambda k: (who[k], np.ptp(cols[k][round(t * fps):round((t + 1) * fps)])))
        y, f0 = cols[worst], round(t * fps)
        seen = [(a, b) for a, b in changes(y) if f0 <= b < f0 + round(fps)]
        out.append(f"{t:.2f}s（第 {f0} 帧）起一秒：" + "，".join(f"{k} {who[k]:g} 次" for k in cols if k in who) + f"。{worst}：")
        for a, b in seen[:most]:
            still = np.abs(y[a:b] - y[a]) <= 0.15 * abs(y[b] - y[a])
            a += int(np.flatnonzero(still)[-1])                    # 停着没变的那几帧跳过，从真正开始变的那一帧写起
            out.append(f"  第 {a}→{b} 帧 {'变亮' if y[b] > y[a] else '变暗'} {y[a]:.2f}→{y[b]:.2f}")
        if len(seen) > most:
            out.append(f"  ……还有 {len(seen) - most} 次（--flash-all 全列）")
    return out


def frame_report(r: Scan) -> list[str]:
    """孤立跳帧、纯色帧，一行一条，第一行是小结。都只是提示。"""
    most = 20
    jumps = sorted(r.jumps, key=lambda j: -j.size)[:most]
    out = [f"[{'OK' if not r.jumps else '??'}] 孤立跳帧（只有一帧和前后都不一样）：{len(r.jumps)} 处" + (f"，列出跳得最厉害的 {most} 处" if len(r.jumps) > most else "")]
    out += [f"      {j.t:.3f}s 第 {j.frame} 帧：{'整屏' if len(j.where) == len(REGION) else '、'.join(j.where)}，差 {j.size:.0f} 级" for j in sorted(jumps, key=lambda j: j.frame)]
    odd, plain = [s for s in r.solids if s.vivid], [s for s in r.solids if not s.vivid]
    out.append(f"[{'OK' if not odd else '??'}] 纯色帧：有颜色的 {len(odd)} 段" + (f"（黑、白、灰 {len(plain)} 段，没列）" if plain else ""))
    out += [f"      {s.t:.3f}s 第 {s.first}{f'–{s.last}' if s.last > s.first else ''} 帧：#{'%02x%02x%02x' % s.rgb}" for s in odd[:most]]
    return out


# ---------------------------------------------------------------- 音画偏移
def stream_starts(path: str) -> dict[str, float]:
    return {x["codec_type"]: float(x.get("start_time", 0) or 0) for x in probe(path)["streams"]}


def av_offset(video: str, song: str, start: float, dur: float = 20.0, sr: int = 48000, lead: float = 0.0) -> int | None:
    """成片音轨相对原曲（从 start 起）晚了几个采样（负数 = 早）；没有音轨返回 None。"""
    from frames import decode_audio
    v = decode_audio(video, lead, dur, sr)
    s = decode_audio(song, start, dur, sr)
    if v is None or s is None or len(v) < sr or len(s) < sr:
        return None
    v, s = v.mean(axis=1), s.mean(axis=1)
    n = min(len(v), len(s))
    v, s = v[:n] - v[:n].mean(), s[:n] - s[:n].mean()
    m = 1 << int(np.ceil(np.log2(2 * n)))
    c = np.fft.irfft(np.fft.rfft(v, m) * np.conj(np.fft.rfft(s, m)), m)
    lim = int(0.25 * sr)
    lags = np.concatenate([np.arange(0, lim), np.arange(-lim, 0)])
    vals = np.concatenate([c[:lim], c[-lim:]])
    return int(lags[int(np.argmax(vals))])


# ---------------------------------------------------------------- 手机频段重击
PHONE_BAND = (350.0, 9000.0)
HIT_WIN, HIT_HOP = 0.2, 0.05


def phone_band_db(x: np.ndarray, sr: int) -> tuple[np.ndarray, np.ndarray]:
    """单声道信号在手机频段（4 阶巴特沃斯高通 350 Hz + 低通 9 kHz）里每 200 ms 一窗（50 ms 一跳）的 RMS 分贝：(窗中心秒, dB)。"""
    from scipy.signal import butter, sosfilt
    y = sosfilt(butter(4, PHONE_BAND, btype="bandpass", fs=sr, output="sos"), x)
    w, h = int(HIT_WIN * sr), int(HIT_HOP * sr)
    if len(y) < w:
        return np.zeros(0), np.zeros(0)
    c = np.concatenate([[0.0], np.cumsum(y.astype(np.float64) ** 2)])
    starts = np.arange(0, len(y) - w + 1, h)
    rms = np.sqrt((c[starts + w] - c[starts]) / w)
    return (starts + w / 2) / sr, 20 * np.log10(np.maximum(rms, 1e-9))


def hit_report(t: np.ndarray, db: np.ndarray, hits: list[float]) -> list[tuple[float, float, float]]:
    """每个重击：(时刻, 它前后 ±150 ms 里最响一窗的 dB, 这一窗在全片所有窗里的百分位 0–100)。"""
    out = []
    for h in hits:
        m = np.abs(t - h) <= 0.15
        if not m.any():
            continue
        v = float(db[m].max())
        out.append((h, v, 100.0 * float((db < v).mean())))
    return out


def config_video_start(root: Path) -> float:
    return video_start(root)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("video")
    ap.add_argument("--song", help="原曲（量音画偏移）；默认项目的 audio/song.wav（存在时）")
    ap.add_argument("--lead", type=float, default=0.0, help="歌开始之前有多少秒片头（警告卡、冷开场）：音画偏移从这之后比")
    ap.add_argument("--start", type=float, help="成片 0 秒对应原曲的秒数；默认 src/config.ts 的 VIDEO_START")
    ap.add_argument("--douyin", help="按抖音常见码率重编码一份到这个路径")
    ap.add_argument("--hits", help="重击时刻（成片秒，逗号分隔）：查手机频段上它们是不是全片最响的几下")
    ap.add_argument("--no-flash", action="store_true", help="不查闪光（3×3 分区）")
    ap.add_argument("--flash-all", action="store_true", help="闪光超限的地方，每一次变化都列出来")
    a = ap.parse_args()
    bad = False
    root = Path.cwd()

    v = stream(probe(a.video), "video")
    if not v:
        raise MediaError(f"{a.video} 里没有画面")
    print(f"视频：{v['width']}x{v['height']} {v['r_frame_rate']} {v['pix_fmt']}")
    tags = (v.get("color_space"), v.get("color_primaries"), v.get("color_transfer"))
    ok = tags == ("bt709", "bt709", "bt709")
    bad |= not ok
    print(f"[{'OK' if ok else '!!'}] 色彩标签 space/primaries/transfer = {tags}（应为 bt709）")

    try:
        i, tp = loudness(a.video)
        ok = tp <= MAX_TP
        bad |= not ok
        print(f"[{'OK' if ok else '!!'}] 真峰值 {tp:.1f} dBTP（≤ {MAX_TP}，防爆音）；响度 {i:.1f} LUFS（只作参考，不压低）")
    except AttributeError:
        print("[--] 没有音轨，跳过真峰值")

    song = a.song or (str(root / "audio/song.wav") if (root / "audio/song.wav").exists() else None)
    if song:
        start = a.start if a.start is not None else config_video_start(root)
        if a.start is None:                                  # 导出按整帧对齐起点（render-par：round(VIDEO_START × fps) / fps），基准也对齐
            fps_v = video(a.video).fps
            start = round(start * fps_v) / fps_v
        off = av_offset(a.video, song, start, lead=a.lead)
        st = stream_starts(a.video)
        if off is None:
            print("[--] 没有音轨，跳过音画偏移")
        else:
            ok = abs(off) <= MAX_AV_SAMPLES
            bad |= not ok
            print(f"[{'OK' if ok else '!!'}] 音画偏移 {off:+d} 采样（{off / 48:+.2f} ms，容差 ±{MAX_AV_SAMPLES}）；"
                  f"流起点 视频 {st.get('video', 0):.4f}s / 音频 {st.get('audio', 0):.4f}s（原曲 {Path(song).name} 从 {start:g}s 起）")
    else:
        print("[--] 没有原曲（--song），跳过音画偏移")

    r = scan(a.video)
    segs = r.black
    bad |= bool(segs)
    print(f"[{'OK' if not segs else '!!'}] 空帧 / 黑场：{len(segs)} 段" + "".join(f"\n      {s:.2f}–{e:.2f}s" for s, e in segs))

    if not a.no_flash:
        fl = flash_report(r.luma, r.fps)
        # 闪光只报告，不算不过：要不要改画面、加不加警告卡由做片的人定（比如片头加警告卡）
        print(f"[{'OK' if not fl else '!!'}] 闪光：3×3 分区，每区每秒 ≤ {MAX_FLASH_PER_S} 次" +
              "".join(f"\n      {name}：" + "，".join(f"{t:.1f}s 起 {n:g} 次/秒" for t, n in hits) for name, hits in fl.items()))
        print("".join(f"      {x}\n" for x in flash_detail(r.luma, r.fps, 10**6 if a.flash_all else 10)), end="")
    print("\n".join(frame_report(r)))

    if a.hits:
        from frames import decode_audio
        x = decode_audio(a.video, 0, 1e5)
        if x is None:
            print("[--] 没有音轨，跳过手机频段重击")
        else:
            t, db = phone_band_db(x.mean(axis=1), 48000)
            top = float(np.percentile(db, 99)) if len(db) else 0.0
            rows = hit_report(t, db, [float(s) for s in a.hits.split(",") if s.strip()])
            print(f"[--] 手机频段（350 Hz–9 kHz）重击：全片最响 1% 的窗在 {top:.1f} dB 以上" +
                  "".join(f"\n      {h:.2f}s：{v:.1f} dB，排在全片 {p:.0f}%" + ("" if p >= 95 else "（不在最响的 5% 里，手机上压不住）")
                          for h, v, p in rows))

    if a.douyin:
        Path(a.douyin).parent.mkdir(parents=True, exist_ok=True)
        run([FFMPEG, "-y", "-hide_banner", "-i", a.video, "-c:v", "libx264", "-b:v", "6M", "-maxrate", "6M", "-bufsize", "12M",
             "-preset", "medium", "-c:a", "aac", "-b:a", "128k", a.douyin])
        print(f"[--] 抖音码率重编码：{a.douyin}（肉眼看暗部色带和细节）")

    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    cli(main)
