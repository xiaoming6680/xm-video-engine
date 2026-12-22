"""两支片子逐段比镜头里动了多少。tools/ref.py motion 用它。

两边都在原片每一帧的时刻去看（50、60 帧的原片隔一帧），所以 24 帧的原片和 60 帧的成片比的是同样长的一步，不造重复帧。
  镜内变化  相邻两次看到的画面的平均差（320×180 灰度，0–255），去掉切点
  动的帧    变化 > 0.3 的占多少：一拍二的片子（两帧才换一张画）约一半
  光流      画面平均挪了多远（320 宽下的像素，--flow）：看动了多远，而不只是变了多少
数字只供参考：内容不一样时本来就不会一样大。比值差得远的段落去逐帧看，是原片有东西在长、在闪、在转而我们没有，还是我们抖得太碎。
"""
from pathlib import Path

import cv2
import numpy as np
from frames import DIFF_H, DIFF_W, imwrite, pyplot, video, watch

STILL = 0.3                     # 变化比它小就当没动（压缩噪声）


def travel(path, times, cut: float, step: int = 1, flow: bool = False) -> dict[str, np.ndarray]:
    """在这些时刻看一支片子：d 每一步的变化；per 隔 step 步一比的变化（窗口里有切点的记 nan）；flow 同样隔 step 步的光流。"""
    back, d, per, fl = [], [], [], []                     # back：往前 step 步的画面
    for im in watch(path, times, (DIFF_W, DIFF_H), "gray"):
        if back:
            d.append(float(cv2.absdiff(im, back[-1]).mean()))
        back.append(im)
        if len(back) > step:
            clean = len(d) % step == 0 and max(d[-step:]) <= cut
            per.append(float(cv2.absdiff(im, back[0]).mean()) if clean else np.nan)
            if flow:
                f = cv2.calcOpticalFlowFarneback(back[0], im, None, 0.5, 3, 15, 3, 5, 1.2, 0) if clean else None
                fl.append(float(np.hypot(f[..., 0], f[..., 1]).mean()) if clean else np.nan)
            back.pop(0)
    pad = [np.nan] * (len(d) - len(per))
    return {"d": np.array(d), "per": np.array(pad + per), "flow": np.array(pad + fl) if flow else np.full(len(d), np.nan)}


def mean(x: np.ndarray) -> float:
    return float(np.nanmean(x)) if np.isfinite(x).any() else float("nan")


def compare(ref, ours, ref_start: float, ours_start: float, t0: float, t1: float, segs: list[tuple[str, float, float]],
            step: int = 1, cut: float = 25.0, flow: bool = False, out: Path | None = None) -> list[tuple[str, float, float, float]]:
    """逐段打印 原片 / 我们 的镜内变化，画成曲线；返回 [(段, 原片, 我们, 比)]。时间都是引擎时间（秒）。"""
    fps = video(ref).rate30
    ts = t0 + np.arange(int((t1 - t0) * fps + 1e-6)) / fps
    R = travel(ref, ts + ref_start, cut, step, flow)
    O = travel(ours, ts - ours_start, cut, step, flow)
    n = min(len(R["d"]), len(O["d"]))
    print(f"每秒看 {fps:g} 次{f'，隔 {step} 次一比' if step > 1 else ''}；镜内变化去掉了 > {cut:g} 的切点")
    print(f"{'段':<8}{'时间':>14}  {'原片':>5}{'我们':>6}{'比':>6}   动的帧%    切点" + ("      光流 原片/我们/比" if flow else ""))
    rows = []
    for name, a, b in segs:
        i, j = max(0, round((a - t0) * fps)), min(n, round((b - t0) * fps))
        if j <= i:
            continue
        x, y = mean(R["per"][i:j]), mean(O["per"][i:j])
        k = y / max(x, 0.05)
        rows.append((name, x, y, k))
        dr, do = R["d"][i:j], O["d"][i:j]
        line = f"{name:<8}{a:6.2f}–{b:6.2f}  {x:6.2f}{y:6.2f}{k:6.2f}  {100 * (dr > STILL).mean():4.0f}/{100 * (do > STILL).mean():<4.0f}  {(dr > cut).sum():>4}/{(do > cut).sum():<4}"
        if flow:
            fx, fy = mean(R["flow"][i:j]), mean(O["flow"][i:j])
            line += f"  {fx:6.2f}{fy:6.2f}{fy / max(fx, 0.01):6.2f}"
        print(line + ("" if not np.isfinite(k) or 0.7 <= k <= 1.4 else "  ← 比原片静" if k < 0.7 else "  ← 比原片躁"))
    if out:
        plot(out, ts[1:n + 1], R["per"][:n], O["per"][:n], [a for _, a, _ in segs], fps)
        print(out)
    return rows


def plot(out: Path, ts: np.ndarray, r: np.ndarray, o: np.ndarray, marks: list[float], fps: float) -> None:
    half = max(1, round(0.25 * fps))                        # 按半秒取均值：一拍二的 0 和非 0 交替不会把曲线拉成锯齿
    smooth = lambda x: [mean(x[max(0, i - half):i + half + 1]) for i in range(len(x))]  # noqa: E731
    plt = pyplot()
    fig, ax = plt.subplots(figsize=(16, 4.5), dpi=110)
    ax.plot(ts, smooth(r), color="#d9a400", lw=1.4, label="原片")
    ax.plot(ts, smooth(o), color="#2a9d5c", lw=1.4, label="我们")
    for t in marks:
        ax.axvline(t, color="#999", lw=0.5)
    ax.set(xlabel="秒", ylabel="镜内变化（0–255，半秒均值）", xlim=(ts[0], ts[-1]) if len(ts) > 1 else None)
    ax.legend(loc="upper right")
    fig.tight_layout()
    fig.canvas.draw()
    imwrite(out, np.asarray(fig.canvas.buffer_rgba())[..., 2::-1])
    plt.close(fig)
