"""纯色底的图抠成透明底：绿底、蓝底、品红底都行，不用模型，不裁边（画布和坐标都不变）。

生图时让它画在一块纯色上（角色身上不要有这个颜色），再跑这个，比抠图模型快，头发丝也保得住：
  py -3 tools/assets/key.py assets/raw/hero.png                       # → assets/cut/hero.png，底色自动从四边取
  py -3 tools/assets/key.py assets/raw/*.png --out assets/cut --trim  # 一批；--trim 裁到有东西的范围（四周留 --margin 像素）
  py -3 tools/assets/key.py a.png --color "#00ff00" --grow -1         # 指定底色；--grow 负数往里收一圈，正数往外放

做法：像素 = 透明度 × 本色 + (1 − 透明度) × 底色。底色只在它自己那一两个通道上高，按高出多少反推透明度，再把底色减掉，
半透明的发丝留下自己的颜色，不带绿边。底色要够纯（灰底、白底不行，用 cutout.py 的模型抠）。
"""
import argparse
import glob
import sys
from pathlib import Path

import cv2
import numpy as np


def read(path: Path) -> np.ndarray:
    im = cv2.imdecode(np.fromfile(path, np.uint8), cv2.IMREAD_UNCHANGED)
    if im is None:
        raise SystemExit(f"{path} 读不出来，不是图片？")
    return im[..., :3].astype(np.float32) / 255


def ground(im: np.ndarray) -> np.ndarray:
    """四边一圈的中位颜色。"""
    n = max(4, min(im.shape[:2]) // 128)
    return np.median(np.concatenate([im[:n].reshape(-1, 3), im[-n:].reshape(-1, 3), im[:, :n].reshape(-1, 3), im[:, -n:].reshape(-1, 3)]), axis=0)


def key(im: np.ndarray, bg: np.ndarray, grow: float = 0.0, lo: float = 0.04, hi: float = 0.96) -> np.ndarray:
    """返回 BGRA，uint8。bg 是底色（BGR，0–1）。"""
    high = bg > (bg.max() + bg.min()) / 2
    spread = float(bg[high].min() - bg[~high].max()) if high.any() and not high.all() else 0.0
    if spread < 0.35:
        raise SystemExit(f"底色 {np.round(bg[::-1] * 255).astype(int).tolist()} 不够纯，分不开。换一块纯绿 / 纯蓝 / 纯品红重画，或者用 tools/assets/cutout.py 的模型抠")
    extra = im[..., high].min(2) - im[..., ~high].max(2)                    # 比另外的通道高出多少：全是底色时等于 spread
    a = np.clip((1 - np.clip(extra / spread, 0, 1) - lo) / (hi - lo), 0, 1)
    if grow:
        k = np.ones((2 * int(np.ceil(abs(grow))) + 1,) * 2, np.uint8)
        a = cv2.GaussianBlur(cv2.dilate(a, k) if grow > 0 else cv2.erode(a, k), (3, 3), 0.7)
    aa = np.maximum(a, 1e-3)[..., None]
    c = np.clip((im - (1 - aa) * bg) / aa, 0, 1)
    cap = c[..., ~high].max(2, keepdims=True)                                # 残留的底色反光：高通道不许超过另外的通道
    c[..., high] = np.where(a[..., None] < 0.995, np.minimum(c[..., high], cap), np.minimum(c[..., high], np.maximum(cap, c[..., high] - np.maximum(extra, 0)[..., None])))
    if ((a > 0.02) & (a < 0.98)).sum() < 0.35 * edge_length(a):              # 有些生图模型的边是硬的，一格一格的：补上抗锯齿
        a, c = soften(a, c)
    return (np.dstack([c, a]) * 255 + 0.5).astype(np.uint8)


def edge_length(a: np.ndarray) -> int:
    """轮廓一共多少像素长。"""
    m = (a > 0.5).astype(np.uint8)
    return int((m - cv2.erode(m, np.ones((3, 3), np.uint8))).sum())


def soften(a: np.ndarray, c: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """硬边变成一两个像素宽的软边。边外原来没有颜色，拿旁边的颜色铺过去，软边才不会发黑。"""
    near = cv2.GaussianBlur(c * a[..., None], (0, 0), 1.6) / np.maximum(cv2.GaussianBlur(a, (0, 0), 1.6), 1e-4)[..., None]
    c = np.where(a[..., None] > 0.5, c, np.clip(near, 0, 1))
    return np.clip((cv2.GaussianBlur(a, (0, 0), 0.85) - 0.06) / 0.88, 0, 1), c


def trim(rgba: np.ndarray, margin: int) -> np.ndarray:
    ys, xs = np.nonzero(rgba[..., 3] > 8)
    if not len(ys):
        return rgba
    h, w = rgba.shape[:2]
    return rgba[max(0, ys.min() - margin):min(h, ys.max() + margin + 1), max(0, xs.min() - margin):min(w, xs.max() + margin + 1)]


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("images", nargs="+")
    ap.add_argument("--out", default="assets/cut", help="输出目录，或只有一张图时的 .png 路径")
    ap.add_argument("--color", help="底色，如 #00ff00；不写就从四边取")
    ap.add_argument("--grow", type=float, default=0.0)
    ap.add_argument("--trim", action="store_true")
    ap.add_argument("--margin", type=int, default=16)
    a = ap.parse_args()
    files = [Path(p) for q in a.images for p in (sorted(glob.glob(q)) or [q])]
    bg = np.array([int(a.color.lstrip("#")[i:i + 2], 16) / 255 for i in (4, 2, 0)], np.float32) if a.color else None
    for f in files:
        im = read(f)
        rgba = key(im, ground(im) if bg is None else bg, a.grow)
        rgba = trim(rgba, a.margin) if a.trim else rgba
        dst = Path(a.out) if a.out.lower().endswith(".png") else Path(a.out) / f"{f.stem}.png"
        dst.parent.mkdir(parents=True, exist_ok=True)
        cv2.imencode(".png", rgba)[1].tofile(dst)
        print(f"{dst}  {rgba.shape[1]}×{rgba.shape[0]}，不透明 {(rgba[..., 3] > 250).mean():.0%}，半透明 {((rgba[..., 3] > 5) & (rgba[..., 3] < 250)).mean():.1%}")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
