"""Snap word starts in data/lyrics.json to the 16th-note grid (data/audio.json beats).

For synthesized / quantised vocals (e.g. UTAU / Vocaloid) that sit on the grid, while the CTC word starts scatter
by up to half a 16th. Skip it for a human singer who phrases off the grid. Each
start moves to the nearest 16th; a word's end becomes the next word's start when they touch (gap < one 16th),
otherwise it is snapped as well. Line start/end follow the words. Keeps the raw times as start_raw/end_raw.

  python analysis/snap_words.py
"""
import argparse
import json
from pathlib import Path

import numpy as np

ROOT = Path.cwd()  # 项目根目录：脚本可以留在引擎里原地跑


def snap_lines(lines, beats):
    """Moves every word of data/lyrics.json's lines onto the 16th grid, in place; returns how far each start moved (s) and the 16th."""
    grid0, Q = beats[0], float(np.median(np.diff(beats))) / 4
    snap = lambda t: float(grid0 + round((t - grid0) / Q) * Q)  # noqa: E731
    moved = []
    for L in lines:
        ws = L["words"]
        for w in ws:
            w.setdefault("start_raw", w["start"])
            w.setdefault("end_raw", w["end"])
            w["start"] = round(snap(w["start_raw"]), 3)
        for i, w in enumerate(ws):
            if i > 0 and w["start"] <= ws[i - 1]["start"]:
                w["start"] = round(ws[i - 1]["start"] + Q, 3)
            moved.append(abs(w["start"] - w["start_raw"]))
        for i, w in enumerate(ws):
            nxt = ws[i + 1]["start"] if i + 1 < len(ws) else None
            e = snap(w["end_raw"])
            if nxt is not None and (nxt - w["end_raw"] < Q or e > nxt):
                e = nxt
            w["end"] = round(max(e, w["start"] + Q * 0.5), 3)
        if ws:
            L["start"], L["end"] = ws[0]["start"], ws[-1]["end"]
    return moved, Q


def main():
    argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter).parse_args()
    beats = json.loads((ROOT / "data" / "audio.json").read_text(encoding="utf-8"))["beats"]
    p = ROOT / "data" / "lyrics.json"
    doc = json.loads(p.read_text(encoding="utf-8"))
    moved, Q = snap_lines(doc["lines"], beats)
    # (hand-written lyrics have no notes; running it twice says so once)
    note = "Word starts snapped to the 16th grid (analysis/snap_words.py); raw CTC times in start_raw/end_raw."
    if note not in doc.get("notes", ""):
        doc["notes"] = f"{doc.get('notes', '')} {note}".strip()
    p.write_text(json.dumps(doc, ensure_ascii=False, indent=1), encoding="utf-8")
    if not moved:
        print("data/lyrics.json 里没有词，什么都没动")
        return
    m = np.array(moved) * 1000
    print(f"snapped {len(m)} words: median move {np.median(m):.0f} ms, max {m.max():.0f} ms (16th = {Q*1000:.0f} ms)")


if __name__ == "__main__":
    main()
