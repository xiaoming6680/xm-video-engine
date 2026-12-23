"""读 prompts.json：每一项要什么、存哪、先后、尺寸。某一项写错了只记在它自己的 bad 里，不影响别的。"""
import json
import math
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path

from .net import GenError

EXT = {
    "image": (".png", ".jpg", ".jpeg", ".webp"),
    "video": (".mp4", ".mov", ".webm", ".mkv"),
    "audio": (".wav", ".mp3", ".flac", ".ogg", ".opus", ".m4a"),
    "model3d": (".glb", ".gltf", ".obj", ".fbx", ".stl", ".ply", ".usdz", ".zip"),
}
FIELDS = {"out", "prompt", "edit", "ref", "after", "size", "kind", "transparent", "provider", "options"}
GREEN = "#00ff00"
COLORS = {GREEN: "pure green", "#0000ff": "pure blue", "#ff00ff": "pure magenta"}


@dataclass
class Item:
    name: str
    out: str = ""                                        # 照原样留着，提示词里要写
    path: Path = Path()
    prompt: str = ""                                     # 新图是 prompt，改图是 edit 的原文
    style: str = ""                                      # 只拼给新图，改图、视频、声音不拼
    edit: bool = False
    refs: list[str] = field(default_factory=list)
    after: list[str] = field(default_factory=list)
    size: str = ""                                       # 原文，如 "Wide 16:9, 1920x1080."
    w: int = 0                                           # 从 size 里认出来的；没写是 0
    h: int = 0
    kind: str = "image"
    transparent: bool = False
    screen: str = ""                                     # 指定了用哪种纯色底（"#ff00ff"）：不管厂商支不支持透明，都画在纯色上再抠
    provider: str = ""
    options: dict = field(default_factory=dict)          # 原样并进请求体，比如视频的 {"duration": 5}
    bad: str = ""

    def words(self, extra: str = "", size: bool = False) -> str:
        """发给接口的提示词。宽高有专门的字段时不写进去，免得它把数字画出来。"""
        text = re.sub(r"\s*Save it as \S+\s*$", "", self.prompt) if self.edit else f"{self.prompt} {self.style}"
        return re.sub(r" {2,}", " ", " ".join(x for x in (text.strip(), extra, self.size if size else "") if x)).strip()

    def codex(self, extra: str = "") -> str:
        """发给 Codex 这类会自己存文件的命令行：一字不差地沿用 codex_gen.py 的写法。"""
        if self.edit:
            text = f"{self.prompt} {extra}".rstrip()
            return text if "Save it as" in text else f"{text} Save it as {self.out}"
        return f"Generate an image: {self.prompt} {self.style} {f'{extra} ' if extra else ''}{self.size} Save it as {self.out}".replace("  ", " ")


def parse_size(text: str) -> tuple[int, int]:
    """"Wide 16:9, 1920x1080." → (1920, 1080)；只写了 16:9 按 1080p 的面积算；认不出来是 (0, 0)。"""
    m = re.search(r"(\d{2,5})\s*[x×*]\s*(\d{2,5})", text, re.I)
    if m and int(m[1]) and int(m[2]):
        return int(m[1]), int(m[2])
    m = re.search(r"(?<![\d.])(\d{1,2}(?:\.\d+)?)\s*[:：]\s*(\d{1,2}(?:\.\d+)?)(?![\d.]*\d)", text)
    if m and float(m[1]) and float(m[2]):
        r = float(m[1]) / float(m[2])
        h = math.sqrt(1920 * 1080 / r)
        return round(h * r / 8) * 8, round(h / 8) * 8
    return 0, 0


def fit(w: int, h: int, rule: dict) -> tuple[int, int]:
    """按这家的尺寸规则改宽高：比例尽量不动，面积、边长、倍数都凑进它的范围。"""
    if rule.get("choices"):                              # 只收（或建议用）固定几种
        sizes = [parse_size(c) for c in rule["choices"]]
        return min(sizes, key=lambda s: (round(abs(math.log(s[0] / s[1] * h / w)), 3), abs(math.log(s[0] * s[1] / (w * h)))))
    if max(w / h, h / w) > rule.get("max_ratio", math.inf) * 1.001:
        raise GenError("params", f"{w}×{h} 太长了，这家最多 {rule['max_ratio']}:1", "改 size，或者画大一些的比例再裁")
    m, lo, hi = rule.get("multiple", 1), rule.get("min_pixels", 1), rule.get("max_pixels", math.inf)
    near, far = rule.get("min_side", 1), rule.get("max_side", math.inf)
    s = max(1.0, math.sqrt(lo / (w * h)), near / min(w, h))
    s = min(s, math.sqrt(hi / (w * h)), far / max(w, h))
    around = lambda x: {max(m, (int(x // m) + i) * m) for i in (-1, 0, 1, 2)}  # noqa: E731
    ok = [(a, b) for a in around(w * s) for b in around(h * s) if lo <= a * b <= hi and near <= min(a, b) and max(a, b) <= far]
    if not ok:
        raise GenError("params", f"{w}×{h} 凑不进这家的尺寸范围")
    off = lambda x: abs(math.log(x[0] / x[1] * h / w))  # noqa: E731
    return min(ok, key=lambda x: (max(0.0, off(x) - 0.012), abs(x[0] - w * s) + abs(x[1] - h * s), off(x)))      # 比例差 1% 以内就挑离原尺寸最近的


def ratio(w: int, h: int, allowed: list[str] | None) -> str:
    """"16:9" 这种写法；这家只收几种比例时取最近的。"""
    if allowed:
        val = lambda r: float(r.split(":")[0]) / float(r.split(":")[1])  # noqa: E731
        return min(allowed, key=lambda r: abs(math.log(val(r) * h / w)))
    g = math.gcd(w, h)
    return f"{w // g}:{h // g}"


def inside(root: Path, rel: str) -> Path:
    """out 的真实位置，必须在项目根目录以内（盘符、..、指到外面的链接都不行）。"""
    p = (root / rel).resolve()
    if not p.is_relative_to(root.resolve()) or p == root.resolve():
        raise ValueError(f"out 不在项目目录里：{rel}")
    return p


def _item(name: str, s: dict, style: str, root: Path) -> Item:
    it = Item(name)
    try:
        if unknown := set(s) - FIELDS:
            print(f"注意 {name}：不认识的字段 {'、'.join(sorted(unknown))}，没用上")
        it.kind = s.get("kind", "image")
        if it.kind not in EXT:
            raise ValueError(f"kind 只有 {'、'.join(EXT)}，写的是 {it.kind!r}")
        it.style = style if it.kind == "image" else ""       # 画风只拼给图：拼进配音里会被念出来
        it.out = s.get("out") or ""
        if not isinstance(it.out, str) or not it.out:
            raise ValueError("没写 out（存到哪）")
        it.path = inside(root, it.out)
        if it.path.suffix.lower() not in EXT[it.kind]:
            raise ValueError(f"out 的后缀要是 {' '.join(EXT[it.kind])}：{it.out}")
        it.edit, it.prompt = "edit" in s, s.get("edit", s.get("prompt"))
        if not isinstance(it.prompt, str) or not it.prompt.strip():
            raise ValueError("没写 prompt（新图）或 edit（改图）")
        for key in ("ref", "after"):
            v = s.get(key) or []
            v = [v] if isinstance(v, str) else v
            if not isinstance(v, list) or not all(isinstance(x, str) for x in v):
                raise ValueError(f"{key} 要写成一个字符串或一列字符串")
            setattr(it, "refs" if key == "ref" else "after", v)
        it.size = s.get("size") or ""
        it.w, it.h = parse_size(it.size)
        it.provider, it.options = s.get("provider") or "", s.get("options") or {}
        if not isinstance(it.options, dict):
            raise ValueError("options 要写成 {字段: 值}")
        t = s.get("transparent") or False
        it.transparent, it.screen = bool(t), t.lower() if isinstance(t, str) else ""
        if it.screen and it.screen not in COLORS:
            raise ValueError(f"transparent 写 true，或者写用哪种纯色底：{'、'.join(COLORS)}")
        if it.transparent and (it.kind != "image" or it.path.suffix.lower() not in (".png", ".webp")):
            raise ValueError(f"要透明底，out 得是 .png 或 .webp：{it.out}")
    except (ValueError, AttributeError, TypeError) as e:
        it.bad = str(e)
    return it


def load(file: Path, root: Path) -> dict[str, Item]:
    if not file.exists():
        sys.exit(f"没有 {file}：先写一份要出哪些图，格式看 --help")
    try:
        raw = json.loads(file.read_text(encoding="utf-8-sig"))
    except ValueError as e:
        sys.exit(f"{file} 不是合法的 JSON：{e}")
    if not isinstance(raw, dict):
        sys.exit(f"{file} 最外层要是 {{名字: {{out, prompt…}}}}")
    style = raw.get("_style") or ""
    items = {n: _item(n, s, style, root) if isinstance(s, dict) else Item(n, bad="这一项要写成 {out, prompt…}") for n, s in raw.items() if not n.startswith("_")}
    made: dict[Path, str] = {}
    for it in items.values():
        if it.bad:
            continue
        if it.path in made:
            it.bad = f"和 {made[it.path]} 存到同一个文件：{it.out}"
        made.setdefault(it.path, it.name)
    for it in items.values():                            # 参考图是别的项要出的：自动排在它后面
        for r in it.refs:
            n = None if "://" in r else made.get((root / r).resolve())
            if n and n != it.name and n not in it.after:
                it.after.append(n)
        if missing := [a for a in it.after if a not in items]:
            it.bad = it.bad or f"after 写的 {'、'.join(missing)} 不在这份清单里"
    return items
