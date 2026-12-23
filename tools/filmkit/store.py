"""film/film.json 的读写。命令行和审片页的服务都只从这里进出：同时写也不会互相盖掉。

  s = load()                      只看
  with edit() as s: …             改：现读最新的，改完写回去，中间别人等着。转码、解码这些慢活在外面做完再进来
"""
import contextlib
import datetime as dt
import json
import os
import re
import threading
import time
from pathlib import Path

ROOT = Path.cwd()
FILM = ROOT / "film"
STATE = FILM / "film.json"
MEDIA, CODE, CACHE, NOTES = FILM / "media", FILM / "code", FILM / ".cache", FILM / "notes"
GATE = FILM / ".cache" / "film.json.lock"
EDGE = 0.5                          # 秒
STALE = 10                          # 秒：写一次只要几毫秒，锁放了这么久是拿着它的进程没了
_THREADS = threading.RLock()

# 一条意见的状态：draft 还没提交 → open 已提交，等处理 → done 说处理好了，等验收 → ok 验收通过。验收不过回到 draft
OPEN = ("draft", "open", "done")


class NoFilm(Exception):
    """这个目录还没有 film/film.json。"""


def now() -> str:
    return dt.datetime.now().isoformat(timespec="seconds")


def patient(f, tries=80):
    """Windows 上文件正被别人读着时，替换、删除会报没权限：退让一下再试。"""
    for k in range(tries):
        try:
            return f()
        except PermissionError:
            if k == tries - 1:
                raise
            time.sleep(0.025)


def fresh(s: dict) -> dict:
    """补上新加的几项；以前记在各段里的「瞬间」并进意见。"""
    for k, empty in (("versions", []), ("targets", []), ("picks", {}), ("overall", ""), ("history", []), ("comments", []), ("rounds", [])):
        s.setdefault(k, empty)
    for p in s["picks"].values():
        for m in p.pop("marks", None) or []:
            s["comments"].append({"id": new_comment(s), "t": m["t"], "v": m["v"], "text": m.get("text", ""), "tags": [], "state": "open", "round": 0})
    return s


def load() -> dict:
    if not STATE.exists():
        raise NoFilm
    return fresh(json.loads(patient(lambda: STATE.read_text(encoding="utf-8"))))


def save(s: dict) -> None:
    FILM.mkdir(parents=True, exist_ok=True)
    tmp = STATE.with_suffix(".tmp")
    tmp.write_text(json.dumps(s, ensure_ascii=False, indent=1), encoding="utf-8", newline="\n")
    patient(lambda: os.replace(tmp, STATE))


@contextlib.contextmanager
def held():
    """同一时间只让一个线程、一个进程改 film.json。"""
    with _THREADS:
        GATE.parent.mkdir(parents=True, exist_ok=True)
        t0 = time.monotonic()
        while True:
            try:
                os.close(os.open(GATE, os.O_CREAT | os.O_EXCL | os.O_WRONLY))
                break
            except (FileExistsError, PermissionError):
                with contextlib.suppress(FileNotFoundError):
                    if time.time() - GATE.stat().st_mtime > STALE:
                        patient(GATE.unlink)
                        continue
                if time.monotonic() - t0 > 3 * STALE:
                    raise TimeoutError(f"film.json 一直被占着：确认没有别的 film.py 在跑，再删掉 {GATE}") from None
                time.sleep(0.01)
        try:
            yield
        finally:
            with contextlib.suppress(FileNotFoundError):
                patient(GATE.unlink)


@contextlib.contextmanager
def edit():
    with held():
        s = load()
        yield s
        save(s)


def rev() -> int:
    """film.json 改过没有：页面隔一会儿问一次。"""
    try:
        return patient(lambda: STATE.stat().st_mtime_ns)
    except FileNotFoundError:
        return 0


def rel(p) -> str:
    p = Path(p).resolve()
    try:
        return p.relative_to(ROOT.resolve()).as_posix()
    except ValueError:
        return str(p)


def mmss(t: float) -> str:
    return f"{int(t // 60)}:{t % 60:05.2f}"


# ---------------------------------------------------------------- 查
def version(s: dict, vid: str) -> dict | None:
    return next((v for v in s["versions"] if v["id"] == vid), None)


def covers(v: dict, seg: dict) -> bool:
    """这一版有没有整段的画面。片子常比歌短一点点，头尾差半秒以内也算。"""
    return v["t0"] <= seg["t0"] + EDGE and seg["t1"] - EDGE <= v["t1"] and v["t1"] > seg["t0"] and v["t0"] < seg["t1"]


def latest(s: dict, seg: dict) -> dict | None:
    return next((v for v in reversed(s["versions"]) if covers(v, seg)), None)


def seg_at(s: dict, t: float) -> dict | None:
    """这一刻在哪一段；落在片尾之后算最后一段。"""
    return next((x for x in reversed(s["segments"]) if t >= x["t0"] - 1e-6), s["segments"][0] if s["segments"] else None)


def seg_name(seg: dict) -> str:
    return f"{seg['id']} {seg['name']}" if seg.get("name") else seg["id"]


def new_comment(s: dict) -> str:
    return f"c{max([int(m[1]) for c in s['comments'] if (m := re.fullmatch(r'c(\d+)', c['id']))], default=0) + 1}"


def said(s: dict, seg: dict) -> list[dict]:
    """这一段里还没了结的意见。"""
    return [c for c in s["comments"] if c["state"] in OPEN and seg_at(s, c["t"]) is seg]
