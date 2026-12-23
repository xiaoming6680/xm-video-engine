"""验图、转格式、抠掉纯色底。Pillow、OpenCV 用到才载入。"""
import importlib.util
import math
import os
from pathlib import Path

from .net import GenError
from .spec import COLORS, GREEN, Item

KEY = Path(__file__).resolve().parent.parent / "assets" / "key.py"
OFF = 0.05                                               # 比例差多少算不对


def screen_words(color: str) -> str:
    return (f"Place the subject on one flat, solid {COLORS[color]} ({color}) background that fills the whole canvas edge to edge: "
            f"no gradient, no shadow, no floor, no texture. Nothing on the subject has this color, and no light of this color falls on it.")


ASK_ALPHA = (f"The background must be fully transparent: output a PNG with a real alpha channel. "
             f"If transparency is impossible, fill the whole background with one flat, solid pure green ({GREEN}) instead, with nothing green on the subject.")


def load(path: Path):
    """打开并真的解码一遍；坏图抛 GenError。"""
    from PIL import Image, UnidentifiedImageError
    try:
        im = Image.open(path)
        im.load()
        return im
    except (UnidentifiedImageError, OSError, ValueError, SyntaxError, Image.DecompressionBombError) as e:
        head = path.read_bytes()[:80] if path.exists() else b""
        raise GenError("result", f"存下来的不是图，或者图是坏的（{type(e).__name__}，开头是 {head[:24]!r}）") from None


def clear_part(im) -> float:
    """完全透明的像素占多少。"""
    if im.mode not in ("RGBA", "LA", "PA") and "transparency" not in im.info:
        return 0.0
    hist = im.convert("RGBA").getchannel("A").histogram()
    return sum(hist[:16]) / sum(hist)


def cut(path: Path):
    """用 tools/assets/key.py 抠掉四边那种纯色，返回 Pillow 的 RGBA 图。"""
    import numpy as np
    from PIL import Image
    if not KEY.exists():
        raise GenError("local", "要抠掉纯色底，但引擎里没有 tools/assets/key.py", f"更新引擎后再跑一遍，会直接抠，不重新出图。原图留在 {path}")
    m = importlib.util.spec_from_file_location("gen_key", KEY)
    mod = importlib.util.module_from_spec(m)
    m.loader.exec_module(mod)
    bgr = np.asarray(load(path).convert("RGB"))[..., ::-1].astype(np.float32) / 255
    try:
        out = mod.key(bgr, mod.ground(bgr), 0.0)
    except SystemExit as e:                              # key.py 是命令行工具，底色不纯时直接退出
        raise GenError("result", f"抠不了底：{e}", "再跑一遍会重出一张；总是这样就给这一项写 \"transparent\": \"#ff00ff\"（换品红底）") from None
    im = Image.fromarray(np.ascontiguousarray(out[..., [2, 1, 0, 3]]), "RGBA")
    if not 0.01 < clear_part(im) < 0.995:
        raise GenError("result", "抠完不是全空就是全实，底色多半没画对", "再跑一遍会重出一张")
    return im


def finish(got: Path, it: Item, raw: Path) -> list[str]:
    """出来的文件 → 验好、抠好、转成 out 的格式，放到 out。返回要提醒的话。

    raw 是抠底前原图的存放处：<名字>.todo.png 表示还没抠成（下次直接接着抠，不重新出图），抠完改名 <名字>.png 留着，方便换参数重抠。"""
    it.path.parent.mkdir(parents=True, exist_ok=True)
    if it.kind != "image":
        head = got.read_bytes()[:64].lstrip()
        if not head or head[:1] == b"<" or (head[:1] == b"{" and it.path.suffix.lower() != ".gltf"):
            raise GenError("result", f"回来的不是{it.kind}文件，开头是 {head[:24]!r}")
        os.replace(got, it.path)
        return []
    im = load(got)
    made = None
    if it.transparent and clear_part(im) < 0.01:
        todo = raw.with_name(raw.stem + ".todo.png")
        todo.parent.mkdir(parents=True, exist_ok=True)
        if got != todo:
            im.close()
            os.replace(got, todo)
        try:
            made = cut(todo)
        except GenError as e:
            if e.kind != "local":                        # 图本身不行：放一边，下次重出
                os.replace(todo, raw)
            raise
        os.replace(todo, raw)
        im = made
    want = {".png": "PNG", ".jpg": "JPEG", ".jpeg": "JPEG", ".webp": "WEBP"}[it.path.suffix.lower()]
    size = im.size
    if made is None and im.format == want:
        im.close()
        if got != it.path:
            os.replace(got, it.path)
    else:
        part = it.path.with_name(it.path.name + ".part")
        flat = im.convert("RGB") if want == "JPEG" or im.mode in ("CMYK", "YCbCr", "F", "I;16B") else im
        flat.save(part, want, **({"quality": 95} if want != "PNG" else {}))
        os.replace(part, it.path)
    return notes(it, *size)


def notes(it: Item, w: int, h: int) -> list[str]:
    if not it.w:
        return []
    if abs(math.log(w / h * it.h / it.w)) > OFF:
        return [f"比例不对：要 {it.w}×{it.h}，出来是 {w}×{h}"]
    return [f"偏小：要 {it.w}×{it.h}，出来是 {w}×{h}"] if w * h < it.w * it.h / 4 else []
