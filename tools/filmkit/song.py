"""听歌确认：把分析结果整理给页面；人在页面上当场改的（速度、强拍、段落、歌词时间）写回去，需要时重跑分析。

歌词只在文件和页面之间走，不打印。
"""
import base64
import json
import subprocess
import sys
import time
from pathlib import Path

from . import store
from .store import ROOT

ANALYSIS = Path(__file__).resolve().parents[2] / "analysis"

DATA, CONFIG, HEARD = ROOT / "data", ROOT / "data/song_config.json", ROOT / "data/listen.json"
MUSIC = ("audio/song.wav", "audio/*.flac", "audio/*.wav", "audio/*.mp3", "audio/*.m4a")
STEMS = {"drums": ("stems4/drums.wav",), "bass": ("stems4/bass.wav",), "vocal": ("stems/vocals.wav", "stems4/vocals.wav"), "other": ("stems4/other.wav",)}
LEVELS = ("rms", "low", "drums", "bass", "vocal", "other")


def read(p: Path):
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def write(p: Path, x, indent=None) -> None:
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(x, ensure_ascii=False, indent=indent, separators=None if indent else (",", ":")), encoding="utf-8", newline="\n")
    store.patient(lambda: tmp.replace(p))


def file() -> Path | None:
    return next((p for pat in MUSIC for p in sorted(ROOT.glob(pat))), None)


def stem(name: str) -> Path | None:
    """单独一轨的文件。只认 STEMS 里的名字。"""
    return next((p for s in STEMS.get(name, ()) if (p := ROOT / "audio" / s).exists()), None)


def events(a: dict) -> dict:
    """每一类声音：{种类: [[时刻, 强弱, 结束或 0], …]}。没跑过 events.py 就用 audio.json 里的鼓点和人声起音。"""
    out: dict = {}
    ev = read(DATA / "events.json")
    for e in (ev or {}).get("events", []):
        out.setdefault(e["type"], []).append([round(e["t"], 3), round(e.get("s", 1), 2), e.get("end", 0)])
    for k, rows in (a.get("onsets") or {}).items():
        if k == "vocal" or not ev:
            out[k] = [[round(x, 3), 1, 0] if isinstance(x, (int, float)) else [round(x[0], 3), round(x[1], 2), 0] for x in rows]
    return out


def summary() -> dict:
    """页面要的：节拍、段落、每一类声音、各轨响度、逐词歌词。没分析过抛 ValueError。"""
    a = read(DATA / "audio.json")
    if not a:
        raise ValueError("尚未分析歌曲")
    ly = read(DATA / "lyrics.json") or {}
    level = {k: base64.b64encode(bytes(min(255, max(0, round(v * 255))) for v in a[k])).decode() for k in LEVELS if a.get(k)}
    return {"name": ROOT.name, "bpm": a["bpm"], "duration": a["duration"], "beats": a["beats"], "first": (a.get("downbeats") or [0.0])[0], "heard": heard(),
            "auto": bool(a.get("sections_auto")), "sections": [{"name": s.get("name") or "", "start": s["start"], "end": s["end"]} for s in a.get("sections") or []],
            "events": events(a), "fps": a["fps"], "level": level, "stems": [k for k in STEMS if stem(k)],
            "lines": [{"start": x["start"], "end": x["end"], "words": [[w["w"], w["start"], w["end"]] for w in x.get("words") or []]} for x in ly.get("lines") or []]}


def stamp(a: dict) -> list:
    """分析结果的样子：重跑过、改过速度、强拍或段落就不一样，要重新听一遍。"""
    return [round(a["bpm"], 2), round((a.get("downbeats") or [0])[0], 2), [[s.get("name") or "", round(s["start"], 1)] for s in a.get("sections") or []]]


def heard(data: Path = DATA) -> bool:
    """人听过、确认过现在这份分析没有。"""
    a, h = read(data / "audio.json"), read(data / HEARD.name)
    return bool(a and h and h.get("stamp") == stamp(a))


def shift(moves: list) -> int:
    """歌词逐行挪时间：[[第几行, 秒], …]。第一次改之前留一份原来的。"""
    p = DATA / "lyrics.json"
    ly = read(p)
    if not ly or not moves:
        return 0
    if not (DATA / "lyrics.before.json").exists():
        write(DATA / "lyrics.before.json", ly)
    for i, d in moves:
        x, d = ly["lines"][int(i)], float(d)
        for part in (x, *(x.get("words") or [])):
            part["start"], part["end"] = round(max(0.0, part["start"] + d), 3), round(max(0.0, part["end"] + d), 3)
    write(p, ly)
    return len(moves)


def apply(body: dict) -> dict:
    """人改过的写进 data/song_config.json。动了速度、强拍要重跑节拍和事件；只改段落当场就换好。done 时记下确认过。返回新的 summary()。"""
    c, a = read(CONFIG) or {}, read(DATA / "audio.json")
    if not a:
        raise ValueError("尚未分析歌曲")
    changed = []
    if body.get("bpm"):
        c["bpm_hint"] = round(float(body["bpm"]), 2)
        c.pop("tempo_map", None)
        changed.append("速度")
    if body.get("first") is not None:
        c["first_downbeat"] = round(float(body["first"]), 3)
        changed.append("强拍")
    again = bool(changed)
    if body.get("sections"):
        rows = sorted((max(0, int(b)), str(name).strip()[:40]) for name, b in body["sections"])
        rows = [[name, None if k == 0 else b, rows[k + 1][0] if k + 1 < len(rows) else None] for k, (b, name) in enumerate(rows)]
        sys.path.insert(0, str(ANALYSIS))                    # 要 numpy，用到才载：查进度时还没装也行
        from sections import place
        placed = place(rows, a["downbeats"], a["duration"])
        if not again and [(s["name"], s["start"]) for s in placed] != [(s.get("name"), s["start"]) for s in a.get("sections") or []]:
            changed.append("段落")
        c["section_bars"], a["sections"] = rows, placed
        a.pop("sections_auto", None)
    moved = shift(body.get("lyrics") or [])
    if moved:
        changed.append(f"{moved} 行歌词的时间")
    if again or body.get("sections"):
        write(CONFIG, c, 1)
    if again:
        r = subprocess.run([sys.executable, str(ANALYSIS / "run.py"), "--only", "analyze,events", "--force"], cwd=ROOT, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=900)
        if r.returncode or "没成功的步骤" in r.stdout:
            raise ValueError("重新分析没有成功：" + "；".join((r.stdout + r.stderr).strip().splitlines()[-3:])[-400:])
    elif body.get("sections"):
        write(DATA / "audio.json", a)
    if body.get("done"):
        write(HEARD, {"at": store.now(), "stamp": stamp(read(DATA / "audio.json")), "changed": changed}, 1)
    return summary()


def wait(timeout: float) -> dict | None:
    """等人确认；等满返回 None。"""
    t0, old = time.monotonic(), HEARD.stat().st_mtime_ns if HEARD.exists() else 0
    while time.monotonic() - t0 < timeout:
        if HEARD.exists() and HEARD.stat().st_mtime_ns != old and heard():
            return read(HEARD)
        time.sleep(1)                                        # 等人，没有别的信号；一秒看一眼文件
    return None
