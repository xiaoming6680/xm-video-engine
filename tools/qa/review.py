"""看片辅助（docs/检查和评审.md「看片」）。

  python tools/qa/review.py out/film.mp4 [--start 0]
      -> out/qa/<名>_sheet.jpg   联系表：每 0.5 秒一帧。几格一行、一格多大按片长定：整片一格 180 px 宽（手机大小下读不读得清，一眼就知道），
                                 十来秒的短片格子大到 480 px。--width 自己定一格多宽
         out/qa/<名>_motion.png  画面运动量（帧差）对歌的 RMS 和段落线：看密度有没有跟着歌起伏
         以及每段的平均运动量和亮度
  python tools/qa/review.py out/film.mp4 strip 24 27.4 8 [--width 480]
      -> out/qa/<名>_strip_24-27.4.jpg  两个时刻之间均匀取 8 帧，一行 4 格（看关键动作，0.2 秒一帧就取 n = 时长 / 0.2）
  python tools/qa/review.py out/film.mp4 onion 24 25 16 [--mode max] [--ref 参考.mp4 --ref-start 0]
      -> out/qa/<名>_onion_24-25.jpg  洋葱皮：16 帧叠成一张，动的部分从冷到暖着色。间距就是速度（挤 = 慢、开 = 快），
         连起来是运动弧线：看缓动对不对、是不是一路匀速、落点前有没有减速，不用看视频也读得出来
         --mode max 是长曝光：这一段的每一帧取最亮，亮的东西走过的路整条留下，断成一截一截就是动作没连上
         --ref 把参考片的同一段放在上面对照（参考的秒 = --ref-start + 我们的秒）

  python tools/qa/review.py refs/xx/ref.mp4 frames [起 止] [--width 384]
      -> out/qa/<名>_frames/s_0012.jpg …  逐帧表：每一帧都在，一秒一张（标帧号和秒），通览用：
         几帧到位、哪帧糊、哪帧换色、一拍几张都数得出来；要看清小字和边缘，用 tools/ref.py look 出大图
         以及 cuts.json（每帧帧差和帧差尖峰：真切点、闪帧、快动作，也有编码器 I 帧的假尖峰）

  python tools/qa/review.py out/film.mp4 rhythm [起 止]
      -> 节奏质地（50、60 帧的片子隔一帧量）：每秒切点、完全停住的帧占比、停顿长度、每秒运动量的起伏。和参考片各跑一次对照：
         手搓感的 PV 里两三成的帧是停住的（步进的保持帧、砸完的停顿），平滑地一直漂的片子接近 0

--start：视频第 0 秒对应的歌曲时间（src/config.ts VIDEO_START），段落和 RMS 按它对齐。
时间参数都是视频时间，帧号从 0 数。真峰值、闪光、空帧、色彩标签用 check_video.py。
"""
import argparse
import json
import sys
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
from frames import MediaError, cli, diffs, frames_at, imwrite, iter_frames, label, sheet, video  # noqa: E402

ROOT = Path.cwd()
HUES = (120, 0)                 # 洋葱皮的颜色：先蓝后红（OpenCV 的色相 0–180）


def qa_dir() -> Path:
    out = ROOT / "out" / "qa"
    out.mkdir(parents=True, exist_ok=True)
    return out


def peaks(d: np.ndarray) -> list[int]:
    """帧差（0–1）的尖峰：比中位数高得多、又比两边都高的帧。"""
    med = float(np.median(d[1:])) if len(d) > 1 else 0.0
    return [i for i in range(1, len(d)) if d[i] > max(0.08, 4 * med) and d[i] >= d[i - 1] and d[i] >= d[min(len(d) - 1, i + 1)]]


def spread(src: Path, t0: float, t1: float, n: int) -> list[int]:
    """t0 到 t1 之间均匀的 n 个时刻，屏幕上各是第几帧。"""
    v = video(src)
    end = (v.count or round(v.seconds * v.fps)) - 1
    return [min(end, v.index(t0 + (t1 - t0) * k / max(1, n - 1))) for k in range(n)]


def strip(src: Path, t0: float, t1: float, n: int, width: int = 480) -> None:
    v, ns = video(src), spread(src, t0, t1, n)
    if v.height > v.width:
        width = width * 9 // 16
    tiles = [label(Image.fromarray(f), f"#{k} {v.time(k):.3f}s") for k, f in zip(ns, frames_at(src, ns, v.fit(width)))]
    p = qa_dir() / f"{src.stem}_strip_{t0:g}-{t1:g}.jpg"
    sheet(tiles, min(n, 4 if v.width >= v.height else 8)).save(p, quality=90)
    print(p)


def frames(src: Path, t0: float = 0.0, t1: float | None = None, width: int = 384) -> None:
    v = video(src)
    out = qa_dir() / f"{src.stem}_frames"
    out.mkdir(parents=True, exist_ok=True)
    per = max(1, round(v.fps))
    cols = 5 if per % 5 == 0 and per % 6 else 6
    if v.height > v.width:
        width = width * 9 // 16
    first, last = v.index(t0), None if t1 is None else v.index(t1)
    tiles, diffs, prev, n = [], [], None, first
    for n, f in enumerate(iter_frames(src, first, last, v.fit(width)), first):
        g = cv2.cvtColor(f, cv2.COLOR_RGB2GRAY).astype(np.float32) / 255
        diffs.append(float(np.abs(g - prev).mean()) if prev is not None else 0.0)
        prev = g
        tiles.append(label(Image.fromarray(f), f"#{n} {v.time(n):.2f}s", px=14))
        if (n + 1) % per == 0:
            sheet(tiles, cols, 0).save(out / f"s_{n // per:04d}.jpg", quality=84)
            tiles = []
    if tiles:
        sheet(tiles, cols, 0).save(out / f"s_{n // per:04d}.jpg", quality=84)
    cuts = [first + i for i in peaks(np.array(diffs))]
    (out / "cuts.json").write_text(json.dumps({"fps": v.fps, "first": first, "frames": len(diffs), "diff": [round(x, 4) for x in diffs],
                                               "cuts": cuts, "cut_times": [round(v.time(c), 3) for c in cuts]}), encoding="utf-8")
    print(f"{len(diffs)} 帧，{v.fps:g} fps，{len(cuts)} 个帧差尖峰 -> {out}")


def rhythm(src: Path, t0: float = 0.0, t1: float | None = None) -> dict:
    v = video(src)
    fps = v.rate30
    a = diffs(iter_frames(src, v.index(t0), None if t1 is None else v.index(t1), (320, 180), "gray", step=round(v.fps / fps)))[1:] / 255
    dur = len(a) / fps
    cuts = peaks(np.r_[0.0, a]) if len(a) else []
    held = a < 0.002  # the same picture as the frame before (a step's hold, a freeze), allowing for compression noise
    runs, r = {}, 0
    for x in list(held) + [False]:
        if x:
            r += 1
        elif r:
            runs[r] = runs.get(r, 0) + 1
            r = 0
    sec = max(1, round(fps))
    w = [a[i:i + sec].mean() for i in range(0, len(a) - sec + 1, sec)]
    res = {"seconds": round(dur, 2), "fps": round(fps, 3), "cuts_per_s": round(len(cuts) / dur, 2) if dur else 0.0, "held": round(float(held.mean()), 3) if len(a) else 0.0,
           "holds": dict(sorted(runs.items())), "median_diff": round(float(np.median(a)), 4) if len(a) else 0.0,
           "swing": round(float(np.std(w) / np.mean(w)), 2) if w and np.mean(w) > 0 else 0.0}
    print(f"{src.name}  {dur:.1f} s（按每秒 {fps:g} 帧量）")
    print(f"  每秒切点 {res['cuts_per_s']:.2f}    完全停住的帧 {res['held']:.0%}    帧差中位数 {res['median_diff']:.4f}    每秒运动量起伏 {res['swing']:.2f}")
    print(f"  停顿长度（帧：次数）{res['holds'] or '没有'}")
    return res


# ---------------------------------------------------------------- 洋葱皮、长曝光
def heat(u: float) -> np.ndarray:
    """0（先）到 1（后）的颜色，RGB。"""
    return cv2.cvtColor(np.uint8([[[round(HUES[0] + (HUES[1] - HUES[0]) * u), 200, 255]]]), cv2.COLOR_HSV2RGB)[0, 0]


def skins(src: Path, t0: float, t1: float, n: int, size: tuple[int, int]) -> np.ndarray:
    """不动的部分是背景（n 帧的中位数，压暗），动的部分按时间从冷到暖着色、越晚越实，最后一帧是原色；底边是图例。"""
    ns = spread(src, t0, t1, n)
    if len(set(ns)) < 2:
        raise MediaError("这一段不到两帧：检查时间范围（视频时间）")
    stack = np.stack(frames_at(src, ns, size)).astype(np.float32)
    bg = np.median(stack, axis=0)
    img = bg * 0.45
    for k, f in enumerate(stack):
        u = k / (n - 1)
        moving = cv2.dilate((np.abs(f - bg).max(axis=2) > 18).astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool)
        col, a = (f, 1.0) if k == n - 1 else (f * 0.5 + heat(u).astype(np.float32) * 0.5, 0.3 + 0.55 * u)
        img[moving] = img[moving] * (1 - a) + col[moving] * a
    img = np.clip(img, 0, 255).astype(np.uint8)
    for k, f in enumerate(ns):
        x, y = 8 + k * 64, img.shape[0]
        if x > img.shape[1] - 60:
            break
        cv2.circle(img, (x + 6, y - 14), 5, heat(k / (n - 1)).tolist(), -1, cv2.LINE_AA)
        cv2.putText(img, f"{video(src).time(f):.2f}", (x + 14, y - 9), cv2.FONT_HERSHEY_SIMPLEX, 0.4, (235, 235, 235), 1, cv2.LINE_AA)
    return img


def exposure(src: Path, t0: float, t1: float, size: tuple[int, int]) -> np.ndarray:
    """长曝光：这一段的每一帧取最亮。"""
    v, img = video(src), None
    for f in iter_frames(src, v.index(t0), v.index(t1) + 1, size):
        img = f if img is None else np.maximum(img, f)
    if img is None:
        raise MediaError("这一段没有帧：检查时间范围（视频时间）")
    return img


def onion(src: Path, t0: float, t1: float, n: int, mode: str = "onion", ref: str | None = None, ref_start: float = 0.0) -> None:
    v = video(src)
    size = v.fit(540 if v.height > v.width else 960)
    draw = lambda p, a, b: skins(p, a, b, n, size) if mode == "onion" else exposure(p, a, b, size)  # noqa: E731
    img = draw(src, t0, t1)
    if ref:
        tiles = [label(Image.fromarray(draw(Path(ref), ref_start + t0, ref_start + t1)), f"参考 {ref_start + t0:.2f}–{ref_start + t1:.2f}s"),
                 label(Image.fromarray(img), f"我们 {t0:.2f}–{t1:.2f}s", "#7f7")]
        img = np.asarray(sheet(tiles, 1))
    print(imwrite(qa_dir() / f"{src.stem}_{mode}_{t0:g}-{t1:g}.jpg", img[..., ::-1], 90))


# ---------------------------------------------------------------- 联系表和运动量曲线
def sections(start: float, dur: float) -> list[tuple[float, str]]:
    """Section starts in video time, from data/audio.json (song time)."""
    p = ROOT / "data" / "audio.json"
    if not p.exists():
        return []
    a = json.loads(p.read_text(encoding="utf-8"))
    out = []
    for s in a.get("sections", []):
        t = s["start"] - start
        if 0 <= t < dur:
            out.append((t, s["name"]))
    return out


def motion_plot(path: Path, lum: np.ndarray, sm: np.ndarray, fps: float, start: float, secs: list[tuple[float, str]]) -> None:
    """运动量、平均亮度和歌的 RMS 画在一起；没有分析数据就只是少了 RMS 和段落线。"""
    A = json.loads((ROOT / "data" / "audio.json").read_text(encoding="utf-8")) if (ROOT / "data" / "audio.json").exists() else {}
    rms = np.array((A.get("features") or {}).get("rms") or A.get("rms") or [0.0])
    n, W, H = len(lum), 1800, 380
    plot = np.full((H, W, 3), 24, np.uint8)
    ri = np.clip(((np.arange(n) / fps + start) * A.get("fps", 100)).astype(int), 0, len(rms) - 1)

    def poly(vals, color, scale):
        pts = np.stack([np.arange(n) * (W - 1) / max(1, n - 1), H - 22 - np.clip(vals * scale, 0, H - 44)], 1).astype(np.int32)
        cv2.polylines(plot, [pts], False, color, 1, cv2.LINE_AA)

    poly(rms[ri], (90, 160, 255), H - 60)
    poly(sm, (120, 255, 120), (H - 60) / max(1e-6, np.percentile(sm, 99)))
    poly(lum, (220, 220, 220), H - 60)
    for t, lab in secs:
        x = int(t * fps * (W - 1) / max(1, n - 1))
        cv2.line(plot, (x, 24), (x, H - 22), (80, 80, 160), 1)
        cv2.putText(plot, lab, (x + 3, 36), cv2.FONT_HERSHEY_SIMPLEX, 0.4, (180, 180, 255), 1)
    for s in range(0, int(n / fps) + 1, 5):
        cv2.putText(plot, str(s), (int(s * fps * (W - 1) / max(1, n - 1)) + 2, H - 6), cv2.FONT_HERSHEY_SIMPLEX, 0.35, (200, 200, 200), 1)
    cv2.putText(plot, "orange: song RMS   green: picture motion   grey: mean luminance", (10, 16), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (230, 230, 230), 1)
    imwrite(path, plot)


SMALL, BIG = 180, 480           # 联系表一格的宽（竖版是高）：长片用小的，短片最大到多少


def grid(n: int, w: int, h: int, cell: int | None = None) -> tuple[int, int]:
    """n 张 w×h 的画面排成一张，(一行几格, 一格多宽)：整张接近 16:10，不会是一条细带，也不宽过 3000 像素。cell：一格多宽自己定。"""
    cols = min(n, max(1, min(16, round((n * 1.6 * h / w) ** 0.5))))
    if cell:
        return max(1, min(cols, 3000 // cell)), cell
    return cols, max(SMALL, min(BIG if w >= h else BIG * w // h, 2880 // cols)) // 2 * 2


def overview(src: Path, start: float, width: int | None = None) -> None:
    v, name, out = video(src), src.stem, qa_dir()
    every = max(1, round(v.fps * 0.5))
    cols, cell = grid(max(1, round((v.count or v.seconds * v.fps) / every)), v.width, v.height, width)
    small, lum, diff, tiles, prev = v.fit(SMALL), [], [], [], None
    for i, f in enumerate(iter_frames(src, size=v.fit(cell))):
        g = cv2.cvtColor(f if cell == SMALL else cv2.resize(f, small, interpolation=cv2.INTER_AREA), cv2.COLOR_RGB2GRAY).astype(np.float32) / 255.0
        lum.append(float(g.mean()))
        diff.append(float(np.abs(g - prev).mean()) if prev is not None else 0.0)
        prev = g
        if i % every == every // 2:
            tiles.append(label(Image.fromarray(f), f"{v.time(i):.1f}", "#ddd", max(11, min(16, cell // 24))))
    sheet(tiles or [Image.fromarray(f)], cols, 2).save(out / f"{name}_sheet.jpg", quality=86)
    lum, k = np.array(lum), max(1, int(v.fps / 4))
    sm = np.convolve(diff, np.ones(k) / k, mode="same")
    dur = len(lum) / v.fps
    secs = sections(start, dur)
    motion_plot(out / f"{name}_motion.png", lum, sm, v.fps, start, secs)

    print(f"{name}: {len(lum)} frames ({dur:.2f} s, {v.fps:g} fps)")
    bounds = [0.0] + [t for t, _ in secs] + [dur]
    for a, b, lab in zip(bounds[:-1], bounds[1:], ["(start)"] + [lab for _, lab in secs]):
        if b - a < 1 / v.fps:
            continue
        i, j = int(a * v.fps), int(b * v.fps)
        print(f"  {lab:10s} {a:6.2f}-{b:6.2f}: motion {sm[i:j].mean():.4f}  luma {lum[i:j].mean():.3f}")
    print(f"  wrote out/qa/{name}_sheet.jpg, out/qa/{name}_motion.png")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("video")
    ap.add_argument("what", nargs="?", choices=["strip", "onion", "frames", "rhythm"], help="省略就出联系表和运动量曲线")
    ap.add_argument("nums", nargs="*", type=float, help="strip 起 止 张数 | onion 起 止 [张数] | frames [起 止] | rhythm [起 止]")
    ap.add_argument("--start", type=float, default=0.0, help="视频第 0 秒对应的歌曲时间")
    ap.add_argument("--width", type=int, help="每格多宽（strip、frames 的竖版按比例收窄）")
    ap.add_argument("--mode", choices=["onion", "max"], default="onion", help="onion：洋葱皮（默认）；max：长曝光")
    ap.add_argument("--ref", help="onion：参考片，同一段放在上面")
    ap.add_argument("--ref-start", type=float, default=0.0, help="我们的第 0 秒对应参考片的第几秒")
    a = ap.parse_args()
    need = {"strip": 3, "onion": 2}.get(a.what, 0)
    if len(a.nums) < need or (a.what in ("frames", "rhythm") and len(a.nums) == 1):
        ap.error(f"{a.what} 要写{' 起 止 张数' if need == 3 else ' 起 止'}（秒）")
    p = Path(a.video) if Path(a.video).is_absolute() else ROOT / a.video
    size = {"width": a.width} if a.width else {}
    if a.what == "strip":
        strip(p, *a.nums[:2], max(1, int(a.nums[2])), **size)
    elif a.what == "onion":
        onion(p, *a.nums[:2], max(2, int(a.nums[2])) if len(a.nums) > 2 else 12, a.mode, a.ref, a.ref_start)
    elif a.what == "frames":
        frames(p, *a.nums[:2], **size)
    elif a.what == "rhythm":
        rhythm(p, *a.nums[:2])
    else:
        overview(p, a.start, **size)


if __name__ == "__main__":
    cli(main)
