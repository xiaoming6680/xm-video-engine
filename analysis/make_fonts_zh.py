"""Chinese fonts (app/src/engine/lang.ts: every Latin family falls back to them glyph by glyph): Noto Sans SC and
Noto Serif SC (SIL OFL), subset to the characters the video prints in Chinese and instanced at the weights it
draws (lang.ts CJK_FAMILIES). The characters come from the lyrics the app loads (data/lyrics.json or
lyrics.approx.json: the lines and their translations, Line.zh; an older-style data/lyrics.zh.json too, if there
is one; an instrumental has none of them) and from every string literal with Chinese in it under app/src (scene
text, the watermark).
Only U+2000 and up are kept (CJK, full-width punctuation, “ ” ‘ ’ … —): Latin, digits and spaces come from
the video's own families (Archivo, IBM Plex Mono, Cormorant), which the Chinese faces stand behind.
Rerun after changing any Chinese text:
  uv run --no-project --with fonttools python <engine>/analysis/make_fonts_zh.py [--gb2312] [--extra <font>[#n]]… [NotoSansSC[wght].ttf] [NotoSerifSC[wght].ttf]
(defaults: the copies Windows 11 ships in C:/Windows/Fonts; Google Fonts has the same files)
--gb2312: also keep every GB2312 character (larger files, for work in progress: new text needs no rerun).
Every character comes with its neighbours in code order (NEAR each side, common ones only): the text animator swaps
Chinese glyphs for their neighbours (app/src/engine/textanim.ts shiftChar: same radical, "almost right"), and only
lands on characters the font has.
A project's own Chinese display faces (a brush script for the translation, a face picked from
tools/font_sheet.py — 马善政, PingFang, 华文行楷…): every .ttf / .otf / .ttc in app/public/fonts/src/zh/, and each
--extra file (#n: the face in a .ttc), is cut to the same characters plus printable ASCII and saved as
app/public/fonts/<file name>.ttf (a variable face keeps its axes); register it in src/config.ts EXTRA_FONTS.
Commercial faces only ever go into that project, never into the base engine (OFL only here).
"""
import argparse
import io
import json
import re
from bisect import bisect_left
from pathlib import Path

ROOT = Path.cwd()  # 项目根目录：脚本可以留在引擎里原地跑
OUT = ROOT / "app" / "public" / "fonts"
WEIGHTS = {"NotoSansSC": [300, 400, 500, 700, 900], "NotoSerifSC": [400, 600]}
NEAR = 6


def strings(x):
    """Every string in a JSON document."""
    if isinstance(x, str):
        yield x
    elif isinstance(x, dict):
        for v in x.values():
            yield from strings(v)
    elif isinstance(x, list):
        for v in x:
            yield from strings(v)


def han(s):
    return any(0x3000 <= ord(c) <= 0x9FFF or 0xF900 <= ord(c) <= 0xFFEF for c in s)


LITERAL = re.compile(r"'(?:\\.|[^'\\\n])*'|\"(?:\\.|[^\"\\\n])*\"|`(?:\\.|[^`\\])*`")



def gb2312():
    """GB2312: the 6763 common characters and the full-width punctuation."""
    chars = set()
    for hi in range(0xA1, 0xF8):
        for lo in range(0xA1, 0xFF):
            try:
                c = bytes([hi, lo]).decode("gb2312")
            except UnicodeDecodeError:  # an unassigned code
                continue
            if ord(c) >= 0x2000:
                chars.add(c)
    return chars


def characters(everything):
    """Every character (U+2000 and up) the video prints: the lyrics' and the string literals' of app/src, each with its
    neighbours; everything: all of GB2312 too."""
    lyrics = [ROOT / "data" / n for n in ("lyrics.json", "lyrics.approx.json", "lyrics.zh.json")]  # 纯音乐都没有：只用 app/src 里的中文
    texts = [s for p in lyrics if p.exists() for s in strings(json.loads(p.read_text(encoding="utf-8")))]
    for f in sorted((ROOT / "app" / "src").rglob("*.ts")):
        texts += [m for m in LITERAL.findall(f.read_text(encoding="utf-8")) if han(m)]
    chars, common = {c for c in "".join(texts) if ord(c) >= 0x2000}, gb2312()
    if everything:
        return sorted(chars | common)
    ideographs = sorted(c for c in common if "\u4e00" <= c <= "\u9fff")
    for c in [c for c in chars if "\u4e00" <= c <= "\u9fff"]:
        i = bisect_left(ideographs, c)
        chars.update(ideographs[max(0, i - NEAR):i + NEAR + 1])
    return sorted(chars)


def subset(src, unicodes, number=-1):
    """The face cut to these characters, every feature and the copyright and licence records kept."""
    from fontTools.subset import Options, Subsetter
    from fontTools.ttLib import TTFont
    f = TTFont(src, fontNumber=number)
    opts = Options()
    opts.name_IDs = ["*"]
    opts.name_languages = ["*"]
    opts.layout_features = ["*"]
    sub = Subsetter(opts)
    sub.populate(unicodes=unicodes)
    sub.subset(f)
    return f


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("sans", nargs="?", default="C:/Windows/Fonts/NotoSansSC-VF.ttf", help="variable Noto Sans SC (default: the copy Windows 11 ships)")
    ap.add_argument("serif", nargs="?", default="C:/Windows/Fonts/NotoSerifSC-VF.ttf", help="variable Noto Serif SC (the same)")
    ap.add_argument("--gb2312", action="store_true", help="also keep every GB2312 character")
    ap.add_argument("--extra", action="append", default=[], metavar="FONT[#N]", help="another face to cut (#n: the face in a .ttc); repeatable")
    a = ap.parse_args()
    from fontTools.ttLib import TTFont
    from fontTools.varLib import instancer

    OUT.mkdir(parents=True, exist_ok=True)
    chars = characters(a.gb2312)
    print(len(chars), "characters:", "".join(chars) if not a.gb2312 else "(GB2312 and the video's)")
    for name, src in (("NotoSansSC", a.sans), ("NotoSerifSC", a.serif)):
        buf = io.BytesIO()
        subset(Path(src), [ord(c) for c in chars]).save(buf)
        for wt in WEIGHTS[name]:
            inst = instancer.instantiateVariableFont(TTFont(io.BytesIO(buf.getvalue())), {"wght": wt}, updateFontNames=False)
            out = OUT / f"{name}-{wt}.ttf"
            inst.save(out)
            print(out.name, out.stat().st_size // 1024, "KB")

    zh = OUT / "src" / "zh"
    own = [str(p) for p in sorted(zh.iterdir()) if p.suffix.lower() in (".ttf", ".otf", ".ttc")] if zh.is_dir() else []
    for spec in a.extra + own:
        path, _, n = spec.partition("#")
        out = OUT / f"{Path(path).stem}{'-' + n if n else ''}.ttf"
        subset(Path(path), [ord(c) for c in chars] + list(range(0x20, 0x7F)), int(n or 0)).save(out)
        print(out.name, out.stat().st_size // 1024, "KB")


if __name__ == "__main__":
    main()
