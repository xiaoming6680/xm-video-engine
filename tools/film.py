"""审片和版本：看过的每一版都留着、按歌的时间对齐；人在审片页上看、写意见、逐段认可，提交以后 Agent 接着做。在项目根目录运行（mv.py film … 就是它）。

  python <引擎>/tools/film.py review [out/v2.mp4] [--note 改了什么] [--fix c3="标题晚 0.3 秒进" …]
      给人看一版，一条命令做完：没分过段先分段 → 收进来（不写视频就收 out/ 里最新的，收过的跳过）→ 开审片页 → 打印链接 → 等人提交 → 打印这一轮的意见。
      放后台跑：人提交了它就结束，输出就是意见。--wait 分钟（默认 120）等满了退出码 3，再敲一遍接着等；--no-wait 只开页面；--open 顺便在这台电脑的浏览器里打开
  python <引擎>/tools/film.py listen
      给人听一遍分析得对不对：几秒打开一个网页，放歌的同时叠上节拍声，速度、强拍、段落、歌词时间不对的人当场就改好，改完自动重跑分析。也是等人确认了才结束
  python <引擎>/tools/film.py feedback [第几轮]                                                        # 再看一遍意见（默认最近一轮），给指着画面说的那几条截图
  python <引擎>/tools/film.py fix v4 c3="图标先进，标题晚 0.3 秒" c5="…"                                # 说明每条意见怎么改的，人在页面上逐条验收

  python <引擎>/tools/film.py init --song audio/song.wav [--range 0,82] [--at 0,10,20 | --every 15]   # 分段（默认读 data/audio.json 的段落；范围默认 config.ts 的起止）
  python <引擎>/tools/film.py add out/draft/v2.mp4 [--id v2] [--offset 0] [--note 改了什么]            # 只收一版：核对偏移、存代码快照，比出和上一版哪里不一样
  python <引擎>/tools/film.py edit v2 --offset 1.5 | --note …                                         # 收错了：改偏移或备注
  python <引擎>/tools/film.py drop v2 [--force]                                                        # 收错了：拿掉这一版（挪进 film/trash/，锁定的不行）
  python <引擎>/tools/film.py target add [参考.mp4 | 图.png] [--from 10 --to 25] [--note 一句话]        # 定方向用的候选：现成的片子、图，或者只有一句话，人在页面上点采用
  python <引擎>/tools/film.py say s03 "我打算：……"                                                     # 动手前把理解写给人确认；认可那段就是同意，写了意见就是不同意
  python <引擎>/tools/film.py page [--port 5190]                                                       # 只开审片页，不等人提交
  python <引擎>/tools/film.py status | plan                                                            # 看现状；把选择整理成拼合表 film/plan.md
  python <引擎>/tools/film.py assemble [--out film/连播.mp4] [--labels] [--res 1280x720]               # 按选择拼一条带声音的连播
  python <引擎>/tools/film.py restore v2                                                               # 把某一版的代码解到 film/restore/v2/，不碰现有文件
  python <引擎>/tools/film.py lock s03 v2 | unlock s03 | pick s03 v2 | recut --at … [--range 起,止]    # 人在对话里定了就这样记

审片页上能做的：整片连着看，回车写意见、画面上拖一个框指着说；新版来了只看改动的地方，上一轮的意见逐条验收；没意见的段落一并认可。
意见的状态：draft 没提交 → open 已提交 → done 收了新版、等验收 → ok 通过。验收不过回到 draft，带着上一次的说明。
--offset：这个视频第 0 秒对应歌的第几秒；片头有 4.5 秒警告卡时写 -4.5。不写就用 app/src/config.ts 的 VIDEO_START（和 check_video.py 一样），没有是 0；
视频有声音时，拿声音在歌里找位置核对：对不上会说，没写 --offset 时直接按声音对齐。
比两版：每秒 4 帧，缩成 320×180 灰度，切 16×9 块，任一块平均差超过 10 算不一样。每次收新版都把各锁定段的差值打出来。
代码快照在收的时候拍：先收版本再改代码；比视频新的代码文件会被列出来。素材（assets/）只记清单，不进快照。
代理、快照、截图放 film/ 里，不进 git。选择、锁定、意见都在 film/film.json，页面和命令行读写同一份，同时写不会互相盖掉。
没标的段落按「没认可」算：plan 会列出来，不要当成可以照搬。
"""
import argparse
import datetime as dt
import json
import os
import re
import shutil
import subprocess
import sys
import time
import webbrowser
import zipfile
from pathlib import Path

sys.path[:0] = [str(Path(__file__).resolve().parent), str(Path(__file__).resolve().parent / "qa")]
from ffmpeg_path import FFMPEG, MediaError, cli  # noqa: E402
from filmkit import feedback, server, song  # noqa: E402
from filmkit.changes import BLOCK, RATE, changed, guard  # noqa: E402
from filmkit.collect import config_range, make_proxy, media, new_id, pick_offset, snapshot, strip  # noqa: E402
from filmkit.store import CACHE, CODE, FILM, MEDIA, ROOT, STATE, NoFilm, edit, latest, load, mmss, now, rel, save, version  # noqa: E402

MUSIC = ("audio/song.wav", "audio/*.flac", "audio/*.wav", "audio/*.mp3", "audio/*.m4a")
PICTURES = (".png", ".jpg", ".jpeg", ".webp")


def segment(s, sid):
    """第几段；没有就停下来说。"""
    return next((x for x in s["segments"] if x["id"] == sid), None) or sys.exit(f"没有这段：{sid}")


def the_version(s, vid):
    return version(s, vid) or sys.exit(f"没有这版：{vid}")


# ---------------------------------------------------------------- 分段
def seg_list(points, name=None):
    pts = sorted(set(round(x, 3) for x in points))
    return [{"id": f"s{i + 1:02d}", "name": (name[i] if name and i < len(name) else ""), "t0": a, "t1": b} for i, (a, b) in enumerate(zip(pts, pts[1:]))]


def cut_points(a, t0, t1):
    if a.at:
        inner = [float(x) for x in a.at.split(",") if x.strip()]
        return [t0] + [x for x in inner if t0 < x < t1] + [t1], None
    if a.every:
        n = max(1, int(round((t1 - t0) / a.every)))
        return [t0 + (t1 - t0) * i / n for i in range(n + 1)], None
    au = ROOT / "data" / "audio.json"
    if au.exists():
        secs = json.loads(au.read_text(encoding="utf-8")).get("sections") or []
        pts, names = [], []
        for s in secs:
            st, en = float(s.get("start", 0)), float(s.get("end", 0))
            if en <= t0 or st >= t1:
                continue
            pts.append(max(st, t0))
            names.append(s.get("name") or s.get("label") or "")
        if len(pts) > 1:
            return pts + [t1], names
        # 分析结果只有一整段：按小节切成 15 秒左右，切点落在强拍上；想换用 recut
        pts = [t0]
        for x in json.loads(au.read_text(encoding="utf-8")).get("downbeats") or []:
            x = float(x)
            if t0 < x < t1 and x - pts[-1] >= 15 and t1 - x >= 6:
                pts.append(x)
        if len(pts) > 1:
            print("歌没有分段信息，按小节切成十几秒一段。想换切点用 recut --at 或 --every")
            return pts + [t1], None
    print("没有段落信息，只分了一整段。要切开用 recut --at 或 --every")
    return [t0, t1], None


def film_range(given, dur):
    """片子用歌的哪段：--range > config.ts 的 VIDEO_START / VIDEO_END > 整首歌。"""
    if given:
        return tuple(float(x) for x in given.split(","))
    cs, ce = config_range()
    if cs is None and ce is None:
        return 0.0, dur
    t0, t1 = cs or 0.0, ce if ce is not None else dur
    print(f"范围按 app/src/config.ts：{mmss(t0)}–{mmss(t1)}（换用 --range 起,止）")
    return t0, t1


def cmd_init(a):
    if STATE.exists():
        sys.exit("film/film.json 已经有了：不覆盖。要重新分段用 recut")
    song = a.song or next((rel(p) for pat in MUSIC for p in sorted(ROOT.glob(pat))), "")
    dur = media(song)["dur"] if song else 0.0
    t0, t1 = film_range(a.range, dur)
    if t1 <= t0:
        sys.exit("不知道片子多长：给 --song 或 --range 起,止")
    pts, names = cut_points(a, t0, t1)
    segs = seg_list(pts, names)
    save({"song": song, "range": [t0, t1], "segments": segs, "versions": [], "targets": [], "picks": {}, "overall": "", "comments": [], "rounds": [], "history": []})
    print(f"分了 {len(segs)} 段：" + "  ".join(f"{x['id']} {x['name']} {mmss(x['t0'])}" if x["name"] else f"{x['id']} {mmss(x['t0'])}" for x in segs))


def cmd_recut(a):
    s = load()
    t0, t1 = (float(x) for x in a.range.split(",")) if a.range else s["range"]
    if t1 <= t0:
        sys.exit("--range 起,止：止要比起大")
    pts, names = cut_points(a, t0, t1)
    with edit() as s:
        if a.range:
            s["range"] = [t0, t1]
            print(f"范围改成 {mmss(t0)}–{mmss(t1)}")
        # 换分段前把人的选择存进 history：段号的含义变了，不能把旧选择算到新段上。意见按时刻记，不受影响
        if s["picks"]:
            s["history"].append({"at": now(), "segments": s["segments"], "picks": s["picks"]})
        s["segments"], s["picks"] = seg_list(pts, names), {}
    print(f"重新分成 {len(s['segments'])} 段。旧选择存在 film.json 的 history 里，需要时对照着重新定")


# ---------------------------------------------------------------- 收版本
def print_guard(rows):
    if not rows:
        return
    print(f"锁定段比对（每秒比 {RATE} 帧，16×9 块里差最大的一块，0–255；超过 {BLOCK:g} 算动到）：")
    for r in rows:
        if r["hit"] or r["block"] is None:
            print(f"  {r['seg']}（锁定 {r['locked']}）：" + (r["why"] or f"最大块差 {r['block']}，变了约 {r['share']:.0%} 的画面  ← 动到了"))
    if same := [r["seg"] for r in rows if r["block"] is not None and not r["hit"]]:
        print(f"  {len(same)} 段没变：{' '.join(same)}")
    if any(r["hit"] for r in rows):
        print("除非对方要求，否则动到的段落继续用锁定的那一版；不要把它们当成新版的改进交上去")


def collect(src, vid="", offset=None, note=""):
    """收一版，返回它。转码、比对这些慢活先做完，最后一下才写 film.json：这中间人在页面上点的都还在。"""
    s, src = load(), Path(src)
    if not src.exists():
        sys.exit(f"没有这个文件：{src}")
    if vid and version(s, vid):
        sys.exit(f"{vid} 已经有了：版本不覆盖，换个 --id")
    if vid and not re.fullmatch(r"[\w.-]+", vid):
        sys.exit("版本号只用字母、数字、点、横线、下划线")
    info, off, st = media(src), pick_offset(s, src, offset), src.stat()
    tmp, zipped = MEDIA / f"_adding-{os.getpid()}.mp4", CODE / f"_adding-{os.getpid()}.zip"
    MEDIA.mkdir(parents=True, exist_ok=True)
    v = {"id": vid or new_id(s, src), "file": rel(tmp), "source": rel(src), "offset": off, "t0": round(off, 3), "t1": round(off + info["dur"], 3), "note": note, "added": now(),
         "w": info["w"], "h": info["h"], "fps": round(info["fps"], 3), "size": st.st_size, "mtime": st.st_mtime}
    r0, r1 = s["range"]
    if v["t1"] <= r0 or v["t0"] >= r1:
        print(f"注意：这一版覆盖歌曲 {mmss(max(v['t0'], 0))}–{mmss(v['t1'])}，和片子的范围 {mmss(r0)}–{mmss(r1)} 没有重叠。检查偏移：视频第 0 秒对应歌的第几秒")
    try:
        v["same"] = make_proxy(src, tmp)                     # True：页面放的就是原片的画质
        if not v["same"]:
            print(f"原片浏览器放不顺，另转了一份（{info['dur']:.0f} 秒）")
        n, newer = snapshot(zipped, st.st_mtime)
        old = next((x for x in reversed(s["versions"]) if x["t0"] < v["t1"] and x["t1"] > v["t0"]), None)
        if old:
            v["vs"], v["changed"] = old["id"], changed(v, old, *s["range"])
        rows = guard(load(), v)                              # （转码的时候人可能又锁了几段，用最新的）
        v["touched"] = [r["seg"] for r in rows if r["hit"]]
        with edit() as s:
            v["id"] = vid or new_id(s, src)
            for key, was, ext in (("file", tmp, "mp4"), ("code", zipped, "zip")):
                to = was.with_name(f"{v['id']}.{ext}")
                os.replace(was, to)
                v[key] = rel(to)
            s["versions"].append(v)
            asked = [c for c in s["comments"] if c["state"] == "open"]
            for c in asked:                                  # 上一轮提的，新版来了就该逐条验收
                c.update(state="done", fixed=v["id"], reply="")
    finally:
        for p in (tmp, zipped):
            p.unlink(missing_ok=True)
    strip(v)
    print(f"收好 {v['id']}：覆盖歌曲 {mmss(max(v['t0'], 0))}–{mmss(v['t1'])}；代码快照 {n} 个文件")
    if old:
        many = v["changed"]
        print(f"和 {old['id']} 比：" + (f"{len(many)} 处画面不一样：" + "  ".join(f"{mmss(a)}–{mmss(b)}" for a, b in many[:12]) + ("……" if len(many) > 12 else "") if many else "画面都一样"))
    if newer:
        print(f"注意：{len(newer)} 个代码文件比视频新（视频渲完后又改过），快照里是改过的样子，restore 出来不一定能重现这条视频："
              + "、".join(newer[:5]) + ("……" if len(newer) > 5 else ""))
    print_guard(rows)
    return v


def cmd_add(a):
    v = collect(a.video, a.id, a.offset, a.note)
    remind(load(), v["id"])


def remind(s, vid):
    """这一版还有哪几条意见没说明怎么改的。"""
    mute = [c for c in s["comments"] if c["state"] == "done" and c.get("fixed") == vid and not c.get("reply")]
    if mute:
        print(f"还有 {len(mute)} 条意见没说明怎么改的：" + "  ".join(f"{c['id']}（{mmss(c['t'])}）" for c in mute[:8]) + f"。写上再给人看：film.py fix {vid} {mute[0]['id']}=\"怎么改的\"")


def cmd_fix(a):
    fix(a.ver, a.what)


def fix(vid, pairs):
    with edit() as s:
        the_version(s, vid)
        for x in pairs:
            cid, eq, words = x.partition("=")
            c = next((c for c in s["comments"] if c["id"] == cid.strip()), None)
            if not eq or not c:
                sys.exit(f"没有这条意见：{cid}" if eq else f"写成 {cid}=\"怎么改的\"")
            c.update(state="done", fixed=vid, reply=words.strip())
    print(f"记下 {len(pairs)} 条意见的处理说明，对方在审片页逐条验收")


def cmd_edit(a):
    if a.offset is None and a.note is None:
        sys.exit("要改什么：--offset 秒 或 --note 文字")
    with edit() as s:
        v = the_version(s, a.ver)
        if a.offset is not None:
            dur = v["t1"] - v["t0"]
            v["offset"], v["t0"], v["t1"] = a.offset, round(a.offset, 3), round(a.offset + dur, 3)
            v.pop("changed", None)                           # 时间挪了，和上一版的比对作废
            print(f"{a.ver} 的偏移改成 {a.offset:g}：覆盖歌曲 {mmss(max(v['t0'], 0))}–{mmss(v['t1'])}")
            locked = [sid for sid, p in s["picks"].items() if p.get("pick") == a.ver and p.get("locked")]
            if locked:
                print(f"注意：{' '.join(locked)} 锁定在这一版，偏移一改，认可过的画面在时间上挪了，跟对方说一声")
        if a.note is not None:
            v["note"] = a.note


def cmd_drop(a):
    """收错的版本拿掉：文件挪进 film/trash/，记录留在 film.json 的 dropped 里，不真删。"""
    with edit() as s:
        v = the_version(s, a.ver)
        used = [sid for sid, p in s["picks"].items() if p.get("pick") == a.ver]
        locked = [sid for sid in used if s["picks"][sid].get("locked")]
        if locked:
            sys.exit(f"{' '.join(locked)} 锁定在 {a.ver}（认可过），不能拿掉。真要拿，先问对方，再 unlock")
        if used and not a.force:
            sys.exit(f"{' '.join(used)} 选的是 {a.ver}：加 --force 会清掉这些选择")
        for sid in used:
            s["picks"][sid].pop("pick", None)
        trash = FILM / "trash" / f"{a.ver}-{dt.datetime.now():%Y%m%d-%H%M%S}"
        trash.mkdir(parents=True, exist_ok=True)
        for k in ("file", "code"):
            p = ROOT / v[k] if v.get(k) else None
            if p and p.exists():
                shutil.move(str(p), str(trash / p.name))
        s["versions"].remove(v)
        s.setdefault("dropped", []).append({**v, "dropped": now(), "trash": rel(trash)})
    print(f"拿掉 {a.ver}：代理和代码快照挪到 {rel(trash)}" + (f"；清掉了 {' '.join(used)} 的选择" if used else ""))


def cmd_target(a):
    s = load()
    if not a.clip and not a.note:
        sys.exit("给一支片子、一张图，或者用 --note 写一句话")
    tid = f"t{len(s['targets']) + 1:02d}"
    t = {"id": tid, "file": "", "source": "", "from": a.start, "to": a.to, "note": a.note or "", "verdict": "", "user_note": ""}
    if a.clip:
        src = Path(a.clip)
        if not src.exists():
            sys.exit(f"没有这个文件：{src}")
        still = src.suffix.lower() in PICTURES
        f = MEDIA / f"target{tid[1:]}{src.suffix.lower() if still else '.mp4'}"
        MEDIA.mkdir(parents=True, exist_ok=True)
        if still:
            shutil.copy2(src, f)
        else:
            make_proxy(src, f, a.start, a.to)
        t.update(file=rel(f), source=rel(src))
    with edit() as s:
        s["targets"].append(t)
    print(f"候选 {tid} 收好了。用 film.py review 给人挑")


# ---------------------------------------------------------------- 状态
def cmd_pick(a):
    with edit() as s:
        segment(s, a.seg)
        if a.ver != "none":
            the_version(s, a.ver)
        s["picks"].setdefault(a.seg, {})["pick"] = a.ver
    print(f"{a.seg} → {a.ver}")


def cmd_lock(a):
    with edit() as s:
        segment(s, a.seg)
        p = s["picks"].setdefault(a.seg, {})
        if a.ver:
            p["pick"] = the_version(s, a.ver)["id"]
        if not p.get("pick") or p["pick"] == "none":
            sys.exit("这段还没选版本：lock 段号 版本号")
        p["locked"] = True
    print(f"{a.seg} 锁定在 {p['pick']}")


def cmd_unlock(a):
    with edit() as s:
        segment(s, a.seg)
        s["picks"].setdefault(a.seg, {})["locked"] = False
    print(f"{a.seg} 解锁")


def cmd_say(a):
    with edit() as s:
        segment(s, a.seg)
        s["picks"].setdefault(a.seg, {}).update(plan=a.text, plan_ok="", plan_fix="")
    print("写好了，等人在审片页上确认")


def cmd_status(a):
    s = load()
    print(f"{len(s['segments'])} 段，{len(s['versions'])} 版：" + " ".join(v["id"] for v in s["versions"]))
    if s["targets"]:
        print("方向候选：" + "  ".join(f"{t['id']}={ {'yes': '采用', 'no': '不采用'}.get(t['verdict'], '没说')}" for t in s["targets"]))
    count = {k: sum(c["state"] == k for c in s["comments"]) for k in ("draft", "open", "done", "ok")}
    if s["comments"]:
        print(f"意见 {len(s['comments'])} 条：没提交 {count['draft']}，等处理 {count['open']}，等验收 {count['done']}，通过 {count['ok']}；提交过 {len(s['rounds'])} 轮")
    for seg in s["segments"]:
        p = s["picks"].get(seg["id"]) or {}
        flag = "锁定" if p.get("locked") else ("已选" if p.get("pick") else "没标")
        n = len([c for c in s["comments"] if c["state"] != "ok" and seg["t0"] <= c["t"] < seg["t1"]])
        extra = (f" 意见:{n}" if n else "") + (f" 理解:{p.get('plan_ok') or '待确认'}" if p.get("plan") else "")
        print(f"  {seg['id']} {mmss(seg['t0'])}–{mmss(seg['t1'])} {seg.get('name', ''):10s} {flag} {p.get('pick', '-')}{extra}")


def cmd_plan(a):
    s = load()
    L = ["# 拼合表（film.py plan 生成）", "", "建议先给人过一眼再动手。没标的段落没被认可，不要写成照搬。", ""]
    last = s["rounds"][-1] if s["rounds"] else None
    if words := s["overall"] or (last or {}).get("overall"):
        L += ["## 整体意见", "", words, ""]
    good = [t for t in s["targets"] if t.get("verdict") == "yes"]
    bad = [t for t in s["targets"] if t.get("verdict") == "no"]
    if good or bad:
        L += ["## 方向", ""] + [f"- 采用：{t['id']} {t['source']}（{t.get('user_note') or t.get('note') or ''}）" for t in good] + [f"- 不采用：{t['id']} {t['source']}（{t.get('user_note') or ''}）" for t in bad] + [""]
    L += ["| 段 | 时间 | 用哪版 | 状态 | 原话和意见 |", "|---|---|---|---|---|"]
    todo, wait = [], []
    for seg in s["segments"]:
        p = s["picks"].get(seg["id"]) or {}
        state = "都不要，重做" if p.get("pick") == "none" else "锁定，不动" if p.get("locked") else "已选" if p.get("pick") else "没标，要重做或再问"
        said = []
        if p.get("plan"):
            ok = p.get("plan_ok")
            said = [f"我打算（同意）：{p['plan']}"] if ok == "yes" else [f"我打算（不同意）：{p['plan']}；改成：{p.get('plan_fix', '')}"] if ok == "no" else [f"我打算（等确认）：{p['plan']}"]
            if ok not in ("yes", "no"):
                wait.append(seg["id"])
        here = [f"{c['v']}@{c['t']:.2f}：{'、'.join(c.get('tags') or [])} {c.get('text', '')}".replace("\n", " ").strip() for c in s["comments"] if c["state"] != "ok" and seg["t0"] <= c["t"] < seg["t1"]]
        words = "；".join(filter(None, [p.get("note", "")] + here + said))
        L.append(f"| {seg['id']} {seg.get('name', '')} | {mmss(seg['t0'])}–{mmss(seg['t1'])} | {p.get('pick', '-')} | {state} | {words.replace('|', '/')} |")
        if not p.get("locked") and (not p.get("pick") or p.get("pick") == "none"):
            todo.append(seg["id"])
    L += ["", f"要重做或再问：{' '.join(todo) if todo else '没有'}", f"「我打算」还没等到确认：{' '.join(wait) if wait else '没有'}", ""]
    out = FILM / "plan.md"
    out.write_text("\n".join(L), encoding="utf-8", newline="\n")
    print(f"写好 {rel(out)}。要重做或再问：{' '.join(todo) if todo else '没有'}；「我打算」等确认：{' '.join(wait) if wait else '没有'}")


def cmd_restore(a):
    v = the_version(load(), a.ver)
    if not v.get("code"):
        sys.exit(f"没有 {a.ver} 的代码快照")
    dst = FILM / "restore" / a.ver
    if dst.exists():
        sys.exit(f"{rel(dst)} 已经有了，不覆盖")
    with zipfile.ZipFile(ROOT / v["code"]) as z:
        z.extractall(dst)
    print(f"{a.ver} 的代码解到 {rel(dst)}。现有文件没动，要什么自己拿")


# ---------------------------------------------------------------- 连播
def cmd_assemble(a):
    s = load()
    if not s["versions"]:
        sys.exit("还没有版本：先 film.py add")
    by = {x["id"]: x for x in s["versions"]}
    last = media(ROOT / s["versions"][-1]["file"])
    fps = last["fps"]
    w, h = (int(x) for x in a.res.split("x")) if a.res else (last["w"], last["h"])
    inputs, parts, rows = [], [], []
    idx = {}
    for i, seg in enumerate(s["segments"]):
        p = s["picks"].get(seg["id"]) or {}
        v = by.get(p.get("pick")) if p.get("pick") not in (None, "none") else None
        how = p.get("pick") or ""
        if v is None and p.get("pick") != "none":
            v = latest(s, seg)
            how = f"{v['id']}（没标，用最新）" if v else "没有版本"
        n_frames = round(seg["t1"] * fps) - round(seg["t0"] * fps)
        if v is None:
            parts.append(f"color=c=black:s={w}x{h}:r={fps}:d={n_frames / fps:.4f},format=yuv420p,setsar=1[v{i}]")
        else:
            if v["id"] not in idx:
                idx[v["id"]] = len(inputs) // 2
                inputs += ["-i", str(ROOT / v["file"])]
            f0 = round((seg["t0"] - v["offset"]) * fps)
            parts.append(f"[{idx[v['id']]}:v]fps={fps},trim=start_frame={f0}:end_frame={f0 + n_frames},setpts=N/({fps}*TB),scale={w}:{h}:flags=lanczos,format=yuv420p,setsar=1[v{i}]")
        rows.append((seg["id"], how))
    label = ""
    if a.labels:
        cache = FILM / ".cache"
        cache.mkdir(parents=True, exist_ok=True)
        font = cache / "label.ttf"
        if not font.exists():
            shutil.copy(Path(__file__).resolve().parents[1] / "app/public/fonts/Archivo-w620-700.ttf", font)
        chain, t = [], 0.0
        for i, seg in enumerate(s["segments"]):
            dur = (round(seg["t1"] * fps) - round(seg["t0"] * fps)) / fps
            tag = re.sub(r"[^\w.-]", "", f"{seg['id']}-{rows[i][1].split('（')[0]}") or seg["id"]
            chain.append(f"drawtext=fontfile=film/.cache/label.ttf:text={tag}:fontsize=28:fontcolor=white:box=1:boxcolor=black@0.6:boxborderw=8:x=20:y=20:enable='between(t,{t:.3f},{t + dur:.3f})'")
            t += dur
        label = "," + ",".join(chain)
    concat = "".join(f"[v{i}]" for i in range(len(s["segments"]))) + f"concat=n={len(s['segments'])}:v=1:a=0{label}[out]"
    graph = ";".join(parts + [concat])
    t0, t1 = s["segments"][0]["t0"], s["segments"][-1]["t1"]
    n_total = round(t1 * fps) - round(t0 * fps)
    out = Path(a.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    cmd = [FFMPEG, "-hide_banner", "-loglevel", "error", "-y"] + inputs
    audio = []
    if s.get("song") and (ROOT / s["song"]).exists():
        cmd += ["-ss", f"{t0:.3f}", "-t", f"{n_total / fps:.4f}", "-i", str(ROOT / s["song"])]
        audio = ["-map", f"{len(inputs) // 2}:a", "-af", "aresample=48000", "-c:a", "aac", "-b:a", "192k"]
    gf = FILM / ".cache" / "assemble.txt"
    gf.parent.mkdir(parents=True, exist_ok=True)
    gf.write_text(graph, encoding="utf-8")
    rest = [str(gf), "-map", "[out]"] + audio + ["-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-movflags", "+faststart", str(out)]
    # 新版 ffmpeg 写法是 -/filter_complex 文件，旧版是 -filter_complex_script 文件
    if subprocess.run(cmd + ["-/filter_complex"] + rest, cwd=ROOT).returncode and subprocess.run(cmd + ["-filter_complex_script"] + rest, cwd=ROOT).returncode:
        sys.exit("拼接失败")
    got = media(out)
    print(f"写好 {rel(out)}：{got['dur']:.3f} 秒（应为 {n_total / fps:.3f}）")
    for sid, how in rows:
        print(f"  {sid} ← {how or '都不要（黑场）'}")
    empty = [sid for sid, how in rows if how == "没有版本"]
    if empty:
        print(f"注意：{' '.join(empty)} 没有版本覆盖，是黑场。如果那里应该有画面，检查 add 时的 --offset")
    if not audio:
        print("注意：没有歌（init 时给 --song），这条连播没有声音")


# ---------------------------------------------------------------- 审片：给人看，等人提交
def newest(s):
    """out/ 里最新的片子，收过的不算。"""
    seen = {(v["source"], v.get("mtime")) for v in s["versions"]}
    films = sorted((p for d in ("out", "out/draft") for p in (ROOT / d).glob("*.mp4")), key=lambda p: p.stat().st_mtime)
    return films[-1] if films and (rel(films[-1]), films[-1].stat().st_mtime) not in seen else None


def open_page(port):
    """审片页的端口；没开就在后台开一个（不跟着这条命令退出，四小时没人用自己关）。"""
    if on := server.running():
        return on
    CACHE.mkdir(parents=True, exist_ok=True)
    server.INFO.unlink(missing_ok=True)
    log = CACHE / "page.log"
    kw = {"start_new_session": True}
    if os.name == "nt":
        flags = subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP
        kw = {"creationflags": flags | subprocess.CREATE_BREAKAWAY_FROM_JOB}
    with open(log, "w", encoding="utf-8") as f:
        cmd, env = [sys.executable, str(Path(__file__).resolve()), "page", "--port", str(port), "--idle", "240"], {**os.environ, "PYTHONUTF8": "1"}
        try:
            subprocess.Popen(cmd, cwd=ROOT, env=env, stdin=subprocess.DEVNULL, stdout=f, stderr=f, **kw)
        except PermissionError:                              # 有的环境不许子进程脱离，跟着它一起也行
            subprocess.Popen(cmd, cwd=ROOT, env=env, stdin=subprocess.DEVNULL, stdout=f, stderr=f, creationflags=flags)
    for _ in range(100):
        if on := server.running():
            return on
        time.sleep(0.15)                                     # 起来了会写 film/.cache/page.json，隔一会儿看一眼
    sys.exit(f"审片页没开起来：{log.read_text(encoding='utf-8', errors='replace')[-600:]}")


def cmd_review(a):
    if not STATE.exists():
        cmd_init(argparse.Namespace(song="", range="", at="", every=0))
    s = load()
    src = Path(a.video) if a.video else newest(s)
    if src and any(v["source"] == rel(src) and v.get("mtime") == src.stat().st_mtime for v in s["versions"] if src.exists()):
        print(f"{rel(src)} 收过了，直接开页面")
        src = None
    vid = collect(src, a.id, a.offset, a.note)["id"] if src else (s["versions"][-1]["id"] if s["versions"] else "")
    if a.fix:
        fix(vid, a.fix)
    s = load()
    if not s["versions"] and not s["targets"] and not any(p.get("plan") for p in s["picks"].values()):
        sys.exit("还没有东西给人看：先渲一版，或者用 film.py target add 放几个方向")
    remind(s, vid)
    url = f"http://127.0.0.1:{open_page(a.port)}"
    print(f"\n审片页：{url}\n把这个链接发给做片的人。", flush=True)
    if a.open:
        webbrowser.open(url)
    if a.no_wait:
        return
    print("等对方提交……（提交以后这条命令自己结束，下面就是意见）\n", flush=True)
    r = feedback.wait(a.wait * 60)
    if not r:
        print("还没有提交。页面还开着，对方写的都在；再敲一遍 review 接着等")
        sys.exit(3)
    tell(r["n"])


def tell(n):
    """打印第 n 轮意见，记下已经读过。"""
    with edit() as s:
        r = next(r for r in s["rounds"] if r["n"] == n)
        r["read"] = True
    feedback.stills(s, r)
    print(feedback.text(s, r))


def cmd_listen(a):
    if not (ROOT / "data/audio.json").exists():
        sys.exit("歌还没分析，先跑 analysis/run.py 歌.flac")
    if song.heard() and not a.again:
        print("现在这份分析已经确认过了。想再听一遍加 --again")
        return
    url = f"http://127.0.0.1:{open_page(a.port)}/listen.html"
    print(f"听歌确认：{url}\n把这个链接发给做片的人：放歌听一遍，节拍声落在鼓点上就点确认；不对的当场能改。", flush=True)
    if a.open:
        webbrowser.open(url)
    if a.no_wait:
        return
    print("等对方确认……\n", flush=True)
    h = song.wait(a.wait * 60)
    if not h:
        print("还没有确认。页面还开着，再敲一遍 listen 接着等")
        sys.exit(3)
    d = song.summary()
    print(f"确认了：{d['bpm']:.2f} 拍/分，第一个强拍在 {d['first']:.2f} 秒" + (f"。对方改了{'、'.join(h['changed'])}，已经写进分析结果" if h["changed"] else "，分析没有要改的"))
    print("段落：" + "  ".join(f"{s['name'] or '（没有名字）'} {mmss(s['start'])}" for s in d["sections"]))


def cmd_feedback(a):
    s = load()
    if not s["rounds"]:
        sys.exit("对方还没有提交过意见")
    n = a.round or s["rounds"][-1]["n"]
    if not any(r["n"] == n for r in s["rounds"]):
        sys.exit(f"没有第 {n} 轮")
    tell(n)


def cmd_page(a):
    server.serve(a.port, a.idle, lambda url: print(f"审片页：{url}　选择和意见存 film/film.json。关掉就断，页面会自己重试保存", flush=True))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sp = ap.add_subparsers(dest="cmd", required=True)

    def sub(name, fn, *args):
        q = sp.add_parser(name)
        q.set_defaults(fn=fn)
        for flags, kw in args:
            q.add_argument(*flags, **kw)
        return q
    arg = lambda *flags, **kw: (flags, kw)  # noqa: E731
    seg, ver, port = arg("seg"), arg("ver"), arg("--port", type=int, default=5190)
    offset = arg("--offset", type=float, default=None, help="视频第 0 秒对应歌的第几秒（片头有卡片时为负）；默认 config.ts 的 VIDEO_START，有声音时自动核对")
    vid = arg("--id", default="", help="默认用文件名（v12.mp4 → v12），文件名不是 v 加数字就接着编")
    cuts = (arg("--at", default="", help="切点（歌曲秒，逗号分隔）"), arg("--every", type=float, default=0, help="每多少秒一段"),
            arg("--range", default="", help="片子用歌的哪段：起,止（init 默认读 app/src/config.ts 的 VIDEO_START / VIDEO_END，没有就整首歌）"))
    sub("review", cmd_review, arg("video", nargs="?", default="", help="给人看的这一版；不写就是 out/ 里最新的"), vid, offset, arg("--note", default="", help="这一版改了什么"),
        arg("--fix", nargs="+", default=[], metavar="c3=怎么改的", help="上一轮的意见各自怎么改的"), arg("--wait", type=float, default=120, help="最多等几分钟（默认 120）"),
        arg("--no-wait", action="store_true", help="只开页面，不等"), arg("--open", action="store_true", help="在这台电脑的浏览器里打开"), port)
    sub("listen", cmd_listen, arg("--again", action="store_true", help="确认过了也再听一遍"), arg("--wait", type=float, default=120), arg("--no-wait", action="store_true"), arg("--open", action="store_true"), port)
    sub("feedback", cmd_feedback, arg("round", nargs="?", type=int, default=0, help="第几轮，默认最近一轮"))
    sub("fix", cmd_fix, ver, arg("what", nargs="+", metavar="c3=怎么改的"))
    sub("init", cmd_init, *cuts, arg("--song", default=""))
    sub("recut", cmd_recut, *cuts)
    sub("add", cmd_add, arg("video"), vid, offset, arg("--note", default=""))
    sub("edit", cmd_edit, ver, arg("--offset", type=float, default=None), arg("--note", default=None))
    sub("drop", cmd_drop, ver, arg("--force", action="store_true", help="有段落选了这一版时，清掉这些选择再拿掉（锁定的不行）"))
    sub("target", cmd_target, arg("action", choices=["add"]), arg("clip", nargs="?", default=""), arg("--from", dest="start", type=float, default=None), arg("--to", type=float, default=None), arg("--note", default=""))
    sub("pick", cmd_pick, seg, ver)
    sub("lock", cmd_lock, seg, arg("ver", nargs="?"))
    sub("unlock", cmd_unlock, seg)
    sub("say", cmd_say, seg, arg("text"))
    sub("status", cmd_status)
    sub("plan", cmd_plan)
    sub("restore", cmd_restore, ver)
    sub("assemble", cmd_assemble, arg("--out", default="film/连播.mp4"), arg("--res", default="", help="默认和最新一版一样"), arg("--labels", action="store_true", help="左上角标段号和版本"))
    sub("page", cmd_page, port, arg("--idle", type=float, default=0, help="没人用满几分钟自己关；0 是一直开"))
    a = ap.parse_args()
    try:
        a.fn(a)
    except NoFilm:
        sys.exit("这个目录还没有 film/film.json：先跑 film.py init")


if __name__ == "__main__":
    cli(main)
