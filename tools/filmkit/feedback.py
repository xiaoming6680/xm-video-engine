"""一轮意见：人在审片页提交时定下来（submit），再写成给 Agent 看的一份（text），指着画面说的那几条配上截图（stills）。
等人提交：wait() 隔一会儿看一眼 film.json，页面据此知道有没有 Agent 在等。"""
import json
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from ffmpeg_path import MediaError, ffmpeg  # noqa: E402

from . import store  # noqa: E402
from .store import CACHE, NOTES, ROOT, load, mmss, now, seg_at, seg_name, version  # noqa: E402

WAITING = CACHE / "waiting.json"
ALIVE = 6                           # 秒：等着的 Agent 每两秒报一次到，这么久没报就当没人在等
SHOT_W = 1280


def undecided(s: dict) -> list[dict]:
    """还没表态的段落：没认可、没说重做、也没有意见。"""
    return [x for x in s["segments"] if not (s["picks"].get(x["id"]) or {}).get("pick") and not store.said(s, x)]


def submit(s: dict, vid: str, approve_rest: bool) -> dict:
    """把手上的意见定成一轮，返回它。vid 是正在看的版本；approve_rest：没表态的段落一并认可（用正在看的这版）。"""
    v, rest = version(s, vid), undecided(s)
    took = [x["id"] for x in rest if approve_rest and v and store.covers(v, x)]
    for sid in took:
        s["picks"].setdefault(sid, {}).update(pick=vid, locked=True)
    n = max((r["n"] for r in s["rounds"]), default=0) + 1
    new = [c for c in s["comments"] if c["state"] == "draft"]
    for c in new:
        c.update(state="open", round=n)
    for sid, p in s["picks"].items():                       # 打算：认可了那段就是同意；提了意见的那段由意见说话
        if p.get("plan") and not p.get("plan_ok"):
            seg = next((x for x in s["segments"] if x["id"] == sid), None)
            p["plan_ok"] = "yes" if p.get("locked") or (approve_rest and sid in {x["id"] for x in rest}) else "no" if seg and store.said(s, seg) else ""
    r = {"n": n, "at": now(), "v": vid, "comments": [c["id"] for c in new], "approved": [x["id"] for x in s["segments"] if (s["picks"].get(x["id"]) or {}).get("locked")],
         "redo": [x["id"] for x in s["segments"] if (s["picks"].get(x["id"]) or {}).get("pick") == "none"], "rest": [x["id"] for x in rest if x["id"] not in took], "overall": s["overall"].strip()}
    s["rounds"].append(r)
    s["overall"] = ""
    return r


def shot_of(c: dict) -> Path:
    """这条意见的截图存在哪。改过框、改过时刻就是另一张。"""
    return NOTES / f"{c['id']}_{c['t']:.2f}.jpg"


def stills(s: dict, r: dict) -> None:
    """给这一轮的意见各截一张图（原片在就从原片截），框出人指的地方。截过的跳过。"""
    for c in s["comments"]:
        v = version(s, c["v"])
        if c["id"] not in r["comments"] or not v or shot_of(c).exists():
            continue
        src = ROOT / v["source"] if (ROOT / v["source"]).exists() else ROOT / v["file"]
        vf = [f"scale={SHOT_W}:-2"]
        if c.get("box"):
            x, y, w, h = c["box"]
            vf.append(f"drawbox=x=iw*{x:.4f}:y=ih*{y:.4f}:w=iw*{w:.4f}:h=ih*{h:.4f}:color=0xff3b30:t=4")
        NOTES.mkdir(parents=True, exist_ok=True)
        tmp = shot_of(c).with_suffix(".tmp.jpg")
        try:
            ffmpeg("-y", "-ss", f"{max(0.0, c['t'] - v['offset']):.3f}", "-i", src, "-frames:v", "1", "-vf", ",".join(vf), "-q:v", "3", tmp, timeout=60)
            os.replace(tmp, shot_of(c))
        except (MediaError, OSError) as e:                   # 截不出图不耽误看字
            print(f"（{c['id']} 的截图没截出来：{e}）", file=sys.stderr)


def line(s: dict, c: dict) -> list[str]:
    seg = seg_at(s, c["t"])
    where = f"（{seg_name(seg)}）" if seg else ""
    words = "；".join(filter(None, ["、".join(c.get("tags") or []), (c.get("text") or "").strip().replace("\n", " ")])) or "（只标了位置，没有写字）"
    out = [f"- {c['id']}  {mmss(c['t'])}{where}{'，看的是 ' + c['v'] if c['v'] else ''}：{words}"]
    for a in c.get("again") or []:
        out.append(f"  改过一次后仍不满意（{a['v']}）：{a['text'].strip().replace(chr(10), ' ')}" + (f"。上次你说：{a['reply']}" if a.get("reply") else ""))
    if shot_of(c).exists():
        out.append(f"  截图{'（红框是对方指的地方）' if c.get('box') else ''}：{store.rel(shot_of(c))}")
    return out


def text(s: dict, r: dict) -> str:
    """给 Agent 看的一份。原话照录。"""
    by, cs = {x["id"]: x for x in s["segments"]}, [c for c in s["comments"] if c["id"] in r["comments"]]
    names = lambda ids: "、".join(f"{seg_name(by[i])}（{mmss(by[i]['t0'])}–{mmss(by[i]['t1'])}）" for i in ids if i in by)  # noqa: E731
    keep = [c for c in cs if "保留" in (c.get("tags") or [])]
    L = [f"# 第 {r['n']} 轮意见（看的是 {r['v']}，{r['at'].replace('T', ' ')}）", ""]
    if r["overall"]:
        L += ["整片：" + r["overall"], ""]
    if fix := [c for c in cs if c not in keep]:
        L += ["要改：", *(x for c in sorted(fix, key=lambda c: c["t"]) for x in line(s, c)), ""]
    if keep:
        L += ["特意说了要保留的：", *(x for c in sorted(keep, key=lambda c: c["t"]) for x in line(s, c)), ""]
    if r["redo"]:
        L += [f"整段重做：{names(r['redo'])}", ""]
    if plans := [(x, s["picks"][x["id"]]) for x in s["segments"] if (s["picks"].get(x["id"]) or {}).get("plan") and s["picks"][x["id"]].get("plan_ok")]:
        L += ["你的打算：", *(f"- {seg_name(x)}：{'同意' if p['plan_ok'] == 'yes' else '不同意' + ('，' + p['plan_fix'] if p.get('plan_fix') else '，见这段的意见')}" for x, p in plans), ""]
    if picked := [t for t in s["targets"] if t.get("verdict")]:
        L += ["方向：", *(f"- {'采用' if t['verdict'] == 'yes' else '不采用'} {t['id']}（{t.get('note') or t.get('source') or ''}）" + (f"：{t['user_note']}" if t.get("user_note") else "") for t in picked), ""]
    v = version(s, r["v"]) or {}
    undone = [i for i in r["approved"] if i in (v.get("touched") or []) and i in s["picks"] and s["picks"][i]["pick"] != r["v"]]
    if undone:                                               # 新版动到了认可过的段落，人看过也没改认新版
        L += [f"{r['v']} 动到了已经认可的段落，对方没有改认：把它们恢复成原来那版的样子：" + "、".join(f"{seg_name(by[i])}（恢复成 {s['picks'][i]['pick']}）" for i in undone if i in by), ""]
    if keep_as := [i for i in r["approved"] if i not in undone]:
        L += [f"已认可，不要再动：{names(keep_as)}", ""]
    if left := [c for c in s["comments"] if c["state"] == "done"]:
        L += [f"你说处理好了、对方还没验收，不算通过：{'、'.join(c['id'] for c in left)}", ""]
    if r["rest"]:
        L += [f"没有表态，不算认可：{names(r['rest'])}", ""]
    ids = " ".join(f'{c["id"]}="怎么改的"' for c in fix[:2]) + (" …" if len(fix) > 2 else "")
    L += ["下一步：" + (f"只改上面这些。渲好新版以后：mv.py review out/新版.mp4 --note \"改了什么\"{' --fix ' + ids if fix else ''}，对方会逐条验收。" if fix or r["redo"] or r["rest"] or r["overall"] else "没有要改的，可以往下走。")]
    return "\n".join(L)


# ---------------------------------------------------------------- 等人提交
def waiting() -> bool:
    """有没有 Agent 正在等。"""
    try:
        return time.time() - json.loads(WAITING.read_text(encoding="utf-8"))["at"] < ALIVE
    except (OSError, ValueError, KeyError):
        return False


def wait(timeout: float) -> dict | None:
    """等到有一轮还没读过的意见，返回它（等之前就提交了的马上返回）；等满 timeout 秒返回 None。"""
    t0, seen = time.monotonic(), None
    CACHE.mkdir(parents=True, exist_ok=True)
    try:
        while time.monotonic() - t0 < timeout:
            WAITING.write_text(json.dumps({"pid": os.getpid(), "at": time.time()}), encoding="utf-8")
            if (now_rev := store.rev()) != seen:
                seen = now_rev
                if r := next((r for r in load()["rounds"] if not r.get("read")), None):
                    return r
            time.sleep(1)                                    # 等人，没有别的信号；一秒看一眼文件时间
        return None
    finally:
        WAITING.unlink(missing_ok=True)
