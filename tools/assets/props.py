"""Turn Codex sticker art drawn on white (art/raw/NAME.png) into transparent stickers + outlines -> assets/props/.

  cutout   only near-white connected to the image border is background, so white inside the object stays; the edge
           gets a soft alpha from how far each pixel is from white, and the white is un-blended out of the edge colour
           (no white fringe). --see-through: every near-white patch wider than a few px goes too (window panes, a ring)
  holes    --holes [MIN]: white background the object closes round (between stems and leaves, inside a shackle, a chain
           link or a key ring) goes too, but only patches of at least MIN px (default 120) that are as flat-white as the
           Codex background; shaded white (petals, feathers, a white plastic body) stays. Highlights are pure white too:
           check the result on a dark background, and raise MIN for a sticker whose highlights are big (a3_compass 3000)
           --fix: apply --holes to the existing assets/props/NAME.png instead of cutting art/raw again (same size, crop,
           outline and earlier options)
  edge     --edge PX: a die-cut sticker border baked in, PX wide, anti-aliased (distance field at 2x): the object over
           a white silhouette grown by PX, holes filled (not with --see-through). Its shadow then follows the white edge
           (library/kit/tactile.ts drawLifted)
  trim     to the object plus a margin
  outline  alpha thresholded, grown by OUTLINE_PAD px, outermost contour simplified to SIMPLIFY px: a line can be
           sewn / walked around the sticker (kit/morph.ts PathWalk)

Writes assets/props/NAME.png and NAME.json ({w, h, outline: [[x, y], ...]}, pixels relative to the sticker centre);
the app serves them at /assets/props/ (vite.config.ts repo-assets).

  python tools/assets/props.py balloon chair        # art/raw/balloon.png, art/raw/chair.png
  python tools/assets/props.py "s_*"                # a glob over art/raw/
  python tools/assets/props.py window --see-through
  python tools/assets/props.py "s_*" --edge 10      # stickers with a 10 px white border
  python tools/assets/props.py d_wildrose --holes   # also the white enclosed between branches
  python tools/assets/props.py a3_compass --holes 3000 --fix   # only the ring's inside, on the existing sticker

For tools/codex_gen.py: one isolated object, centred, generous empty margin all round, plain pure white background.
"""
import argparse
import json
import sys
from pathlib import Path

import cv2
import numpy as np
from PIL import Image
from scipy import ndimage

ROOT = Path.cwd()  # run from the project root
RAW = ROOT / "art" / "raw"
OUT = ROOT / "assets" / "props"
OUTLINE_PAD = 14
SIMPLIFY = 2.5
EDGE_RGB = (255, 255, 255)


def cutout(rgb: np.ndarray, see_through: bool = False) -> np.ndarray:
    """RGBA with the border-connected white background removed (soft edge, white fringe pulled out)."""
    f = rgb.astype(np.float32)
    mn = f.min(axis=2)
    sat = f.max(axis=2) - mn
    whiteish = (mn > 232) & (sat < 22)
    lab, _ = ndimage.label(whiteish)
    border = set(np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]]))) - {0}
    bg = np.isin(lab, list(border))
    if see_through:
        bg = whiteish & (ndimage.binary_opening(whiteish, iterations=2) | bg)
    # soft alpha in a thin band around the object: how far from white the pixel is
    near = ndimage.binary_dilation(bg, iterations=3) & ~bg
    a = np.where(bg, 0.0, 1.0)
    soft = np.clip((255 - mn) / 70, 0, 1)
    a = np.where(near, soft, a)
    a = ndimage.gaussian_filter(a, 0.6)
    a = np.where(bg & ~near, 0.0, a)
    # un-blend white from the edge pixels: c = a*obj + (1-a)*white -> obj = (c - (1-a)*255) / a
    obj = np.where(a[..., None] > 0.05, (f - (1 - a[..., None]) * 255) / np.maximum(a[..., None], 0.05), f)
    return np.dstack([np.clip(obj, 0, 255), a * 255]).astype(np.uint8)


def open_holes(rgba: np.ndarray, min_area: int = 120) -> np.ndarray:
    """Clear the enclosed background that cutout() leaves opaque (it only removes white touching the border).

    A near-white patch goes when it is at least min_area px and as flat as the Codex background: mean of the darkest
    channel >= 248.5 and >= 30 % of it at 252+. Shaded white (petals, feathers: mean about 238-246) stays. Its rim gets
    the same soft alpha and white un-blend as cutout(); the rest of the sticker is untouched."""
    f = rgba[..., :3].astype(np.float32)
    a0 = rgba[..., 3].astype(np.float32) / 255
    mn = f.min(axis=2)
    sat = f.max(axis=2) - mn
    whiteish = (a0 > 0.78) & (mn > 232) & (sat < 22)
    lab, n = ndimage.label(whiteish)
    if not n:
        return rgba
    idx = np.arange(1, n + 1)
    area = ndimage.sum(whiteish, lab, idx)
    mean = ndimage.mean(mn, lab, idx)
    pure = ndimage.mean(mn >= 252, lab, idx)
    hole = np.isin(lab, idx[(area >= min_area) & (mean >= 248.5) & (pure >= 0.3)])
    if not hole.any():
        return rgba
    near = ndimage.binary_dilation(hole, iterations=3) & ~hole
    a = np.where(hole, 0.0, a0)
    a = np.where(near, np.minimum(a0, np.clip((255 - mn) / 70, 0, 1)), a)
    zone = ndimage.binary_dilation(hole, iterations=5)  # soften only around the holes
    a = np.where(zone, ndimage.gaussian_filter(a, 0.6), a)
    a = np.where(hole & ~near, 0.0, np.minimum(a, a0))
    # the rim was opaque before, i.e. its colour is obj blended with white: un-blend like cutout()
    redo = zone & (a0 > 0.99) & (a < 0.999) & (a > 0.05)
    obj = np.where(redo[..., None], (f - (1 - a[..., None]) * 255) / np.maximum(a[..., None], 0.05), f)
    return np.dstack([np.clip(obj, 0, 255), a * 255]).astype(np.uint8)


def add_edge(rgba: np.ndarray, px: float, fill_holes: bool = True) -> np.ndarray:
    """The object over a white border `px` wide: distance to the object at 2x, coverage of the grown shape, back to 1x."""
    a = rgba[..., 3].astype(np.float32) / 255
    h, w = a.shape
    m2 = cv2.resize(a, (w * 2, h * 2), interpolation=cv2.INTER_LINEAR) > 0.5
    if fill_holes:
        m2 = ndimage.binary_fill_holes(m2)
    d2 = cv2.distanceTransform((~m2).astype(np.uint8), cv2.DIST_L2, 5)  # 2x px to the object, 0 inside
    e = cv2.resize(np.clip(2 * px + 0.5 - d2, 0, 1).astype(np.float32), (w, h), interpolation=cv2.INTER_AREA)
    # object over the edge (straight alpha): A = a + e(1 - a), colour = (obj a + white e (1 - a)) / A
    A = a + e * (1 - a)
    col = (rgba[..., :3].astype(np.float32) * a[..., None] + np.array(EDGE_RGB, np.float32) * (e * (1 - a))[..., None]) / np.maximum(A, 1e-4)[..., None]
    return np.dstack([np.clip(col, 0, 255), A * 255]).astype(np.uint8)


def outline(alpha: np.ndarray) -> list[list[float]]:
    m = (alpha > 110).astype(np.uint8)
    m = cv2.dilate(m, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * OUTLINE_PAD + 1,) * 2))
    m = cv2.morphologyEx(m, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (25, 25)))
    cs, _ = cv2.findContours(m, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    c = max(cs, key=cv2.contourArea)
    return cv2.approxPolyDP(c, SIMPLIFY, True)[:, 0, :].astype(float).tolist()


def run(src: Path, see_through: bool, edge: float = 0, holes: int = 0) -> None:
    rgba = cutout(np.asarray(Image.open(src).convert("RGB")), see_through)
    if holes:
        rgba = open_holes(rgba, holes)
    if edge > 0:
        rgba = add_edge(rgba, edge, fill_holes=not see_through)
    a = rgba[..., 3]
    ys, xs = np.where(a > 8)
    if not len(xs):
        print(f"{src.stem}: nothing but white, skipped")
        return
    pad = OUTLINE_PAD + 24
    x0, x1 = max(0, xs.min() - pad), min(a.shape[1], xs.max() + pad + 1)
    y0, y1 = max(0, ys.min() - pad), min(a.shape[0], ys.max() + pad + 1)
    crop = rgba[y0:y1, x0:x1]
    Image.fromarray(crop, "RGBA").save(OUT / f"{src.stem}.png")
    h, w = crop.shape[:2]
    pts = [[round(x - w / 2, 1), round(y - h / 2, 1)] for x, y in outline(crop[..., 3])]
    (OUT / f"{src.stem}.json").write_text(json.dumps({"w": w, "h": h, "outline": pts}), encoding="utf-8")
    print(f"{src.stem}: {w}x{h}, outline {len(pts)} pts")


def fix(dst: Path, holes: int) -> None:
    """--holes on a sticker that is already in assets/props (its .json outline is the outer contour: unchanged)."""
    rgba = np.asarray(Image.open(dst).convert("RGBA"))
    out = open_holes(rgba, holes)
    gone = int(((rgba[..., 3] > 200) & (out[..., 3] < 30)).sum())
    if gone:
        Image.fromarray(out, "RGBA").save(dst)
    print(f"{dst.stem}: {gone} px of enclosed white cleared")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("names", nargs="+", help="art/raw/ 里的文件名（不带 .png），可以用通配符，如 \"s_*\"")
    ap.add_argument("--see-through", action="store_true", help="稍宽的白块都抠掉（窗格、圆环中间）")
    ap.add_argument("--edge", type=float, default=0.0, metavar="PX", help="加一圈这么宽的白边（贴纸）")
    ap.add_argument("--holes", type=int, default=0, metavar="[MIN]", help="被物体围住的白底也抠掉，至少 MIN 像素才算（不写数就是 120）")
    ap.add_argument("--fix", action="store_true", help="只把 --holes 用到已经做好的 assets/props/ 贴纸上，不重新抠")
    argv = sys.argv[1:]
    for i in [i for i, x in enumerate(argv) if x == "--holes" and not "".join(argv[i + 1:i + 2]).isdigit()][::-1]:
        argv.insert(i + 1, "120")           # --holes 后面直接跟名字：argparse 会把名字当成数
    a = ap.parse_args(argv)
    if a.fix and not a.holes:
        ap.error("--fix 要和 --holes 一起用")
    OUT.mkdir(parents=True, exist_ok=True)
    folder = OUT if a.fix else RAW
    for name in a.names:
        files = sorted(folder.glob(f"{name}.png"))
        if not files:
            print(f"{name}: no {folder.relative_to(ROOT).as_posix()}/{name}.png")
        for f in files:
            fix(f, a.holes) if a.fix else run(f, a.see_through, a.edge, a.holes)


if __name__ == "__main__":
    for _s in (sys.stdout, sys.stderr):
        _s.reconfigure(encoding="utf-8", errors="replace")      # Windows 的管道默认 GBK，Agent 读到的是乱码
    main()
