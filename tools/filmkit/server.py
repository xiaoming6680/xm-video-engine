"""审片页的服务。只监听 127.0.0.1；只给 film.json 里登记过的片子和 page/ 里的文件，不接受路径。

  GET  /                         审片页；/listen.html 听歌确认；/style.css、/app.js…… 是 page/ 里的文件
  GET  /api/who                  是哪个项目的
  GET  /api/state                film.json，外加项目名、小节线、有没有 Agent 在等
  GET  /api/rev                  film.json 改过没有：页面隔一会儿问一次，新版来了自己更新
  GET  /peaks                    歌的响度，时间轴上画波形
  GET  /m?v=v3  /src?v=v3  /t?t=t01  /strip?v=v3      代理、原片、方向参考、每秒一格的缩略图
  POST /api/save  {picks, comments, targets, overall}  按项合并，只收人能改的字段
  POST /api/submit  {v, approve_rest}                  提交这一轮
  GET  /api/song、/song、/stem?k=drums、/peaks?whole=1   听歌确认要的：分析结果、歌、单独一轨、整首的波形
  POST /api/song  {bpm, first, sections, lyrics, done}  人当场改的，写回去、重跑分析（song.py）
"""
import json
import mimetypes
import os
import re
import socketserver
import sys
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from ffmpeg_path import MediaError  # noqa: E402

from . import collect, feedback, song, store  # noqa: E402
from .store import CACHE, ROOT, edit, load  # noqa: E402

PAGE = Path(__file__).resolve().parent / "page"
INFO = CACHE / "page.json"                                  # 正开着的那个服务：端口、进程号
PICK_FIELDS, NOTE_FIELDS = ("pick", "locked", "plan_ok", "plan_fix"), ("t", "v", "text", "tags", "box", "state", "again", "at")
MAX_BODY = 4 << 20
BUCKETS = 2400                                              # 波形分成几格
_making = threading.Lock()                                  # 缩略图一次做一张


def peaks(whole=False) -> bytes:
    """歌的响度，0–255，等分成 BUCKETS 格（film.json 的 range 那一段，whole 是整首）。算一次存着。没有歌或者读不了是空的。"""
    if whole:
        track, span = song.file(), [0.0, song.summary()["duration"]]
    else:
        s = load()
        track, span = ROOT / s["song"] if s.get("song") else None, s["range"]
    if not track or not track.exists():
        return b"[]"
    out, key = CACHE / ("peaks.song.json" if whole else "peaks.json"), [track.stat().st_mtime_ns, span]
    if out.exists() and (old := json.loads(out.read_text(encoding="utf-8")))["key"] == key:
        return json.dumps(old["peaks"]).encode()
    import numpy as np
    sr = 8000
    x = collect.pcm(track, sr)
    if x is None:
        return b"[]"
    e = np.linspace(span[0] * sr, span[1] * sr, BUCKETS + 1).astype(int)
    lv = np.array([np.sqrt(np.mean(c * c)) if len(c := x[max(a, 0):max(b, 0)]) else 0.0 for a, b in zip(e, e[1:])])
    p = (np.sqrt(lv / max(lv.max(), 1e-9)) * 255).astype(int).tolist()
    CACHE.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps({"key": key, "peaks": p}), encoding="utf-8")
    return json.dumps(p).encode()


def bars(s: dict) -> list[float]:
    """小节线（歌曲秒）；没有分析结果是空的。"""
    try:
        a = json.loads((ROOT / "data/audio.json").read_text(encoding="utf-8"))
        return [round(float(x), 3) for x in a.get("downbeats") or [] if s["range"][0] <= x <= s["range"][1]]
    except (OSError, ValueError, TypeError):
        return []


def merge(s: dict, body: dict) -> None:
    """把页面送来的改动并进去：按段、按条合并，同一页开两份也只会盖掉同一处。"""
    if isinstance(body.get("overall"), str):
        s["overall"] = body["overall"]
    segs = {x["id"] for x in s["segments"]}
    for sid, patch in (body.get("picks") or {}).items():
        if sid in segs:
            s["picks"].setdefault(sid, {}).update({k: v for k, v in patch.items() if k in PICK_FIELDS})
    for cid, patch in (body.get("comments") or {}).items():
        old = next((c for c in s["comments"] if c["id"] == cid), None)
        if patch is None:
            s["comments"] = [c for c in s["comments"] if c["id"] != cid]
        elif re.fullmatch(r"c\d+", cid):
            new = {k: v for k, v in patch.items() if k in NOTE_FIELDS}
            if old:
                old.update(new)
            elif "t" in new and "v" in new:
                s["comments"].append({"id": cid, "text": "", "tags": [], "state": "draft", **new})
    for t in s["targets"]:
        if patch := (body.get("targets") or {}).get(t["id"]):
            t.update({k: v for k, v in patch.items() if k in ("verdict", "user_note")})


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def send(self, code, body: bytes, ctype="application/json; charset=utf-8", cache="no-store"):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def json(self, data, code=200):
        self.send(code, json.dumps(data, ensure_ascii=False).encode())

    def trusted(self) -> bool:
        """只认从本机地址来的：别的网站就算把域名指到 127.0.0.1，也读不到、改不了。"""
        self.server.last = time.time()
        host = (self.headers.get("Host") or "").rsplit(":", 1)[0]
        if host in ("127.0.0.1", "localhost"):
            return True
        self.send(403, b"{}")
        return False

    def do_GET(self):
        if not self.trusted():
            return
        u = urllib.parse.urlparse(self.path)
        q = {k: v[0] for k, v in urllib.parse.parse_qs(u.query).items()}
        try:
            if u.path == "/api/who":
                return self.json({"name": ROOT.name})
            if u.path == "/api/song":
                return self.json(song.summary())
            if u.path == "/song":
                return self.media(song.file() or ROOT / "没有")
            if u.path == "/stem":
                return self.media(song.stem(q.get("k", "")) or ROOT / "没有")
            if u.path == "/api/rev":
                return self.json({"rev": str(store.rev()), "waiting": feedback.waiting()})
            if u.path == "/api/state":
                r = str(store.rev())
                s = load()
                return self.json({**s, "rev": r, "name": ROOT.name, "bars": bars(s), "waiting": feedback.waiting()})
            if u.path == "/peaks":
                return self.send(200, peaks("whole" in q))
            if u.path in ("/m", "/src", "/strip"):
                v = store.version(load(), q.get("v", ""))
                if not v:
                    return self.send(404, b"{}")
                if u.path == "/strip":
                    with _making:
                        return self.send(200, collect.strip(v).read_bytes(), "image/jpeg", "private, max-age=86400")
                return self.media(ROOT / (v["file"] if u.path == "/m" else v["source"]))
            if u.path == "/t":
                t = next((t for t in load()["targets"] if t["id"] == q.get("t")), None)
                return self.media(ROOT / t["file"]) if t and t.get("file") else self.send(404, b"{}")
            name = u.path.lstrip("/") or "index.html"
            if name in os.listdir(PAGE):
                kind = "text/javascript" if name.endswith(".js") else mimetypes.guess_type(name)[0] or "application/octet-stream"
                return self.send(200, (PAGE / name).read_bytes(), f"{kind}; charset=utf-8")
            self.send(404, b"{}")
        except store.NoFilm:
            self.json({"error": "尚未建立 film/film.json"}, 404)
        except (MediaError, ValueError) as e:
            self.json({"error": str(e)}, 500)

    def media(self, p: Path):
        """片子、图片，支持从中间取一截（拖进度条靠它）。"""
        if not p.is_file():
            return self.send(404, b"{}")
        size, m = p.stat().st_size, re.match(r"bytes=(\d*)-(\d*)", self.headers.get("Range", ""))
        a, b = 0, size - 1
        if m and m[1]:
            a, b = int(m[1]), min(int(m[2]) if m[2] else b, b)
        elif m and m[2]:
            a = max(0, size - int(m[2]))
        if a > b:
            self.send_response(416)
            self.send_header("Content-Range", f"bytes */{size}")
            self.send_header("Content-Length", "0")
            return self.end_headers()
        self.send_response(206 if m else 200)
        self.send_header("Content-Type", mimetypes.guess_type(p.name)[0] or "video/mp4")
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Cache-Control", "private, max-age=86400")
        self.send_header("Content-Length", str(b - a + 1))
        if m:
            self.send_header("Content-Range", f"bytes {a}-{b}/{size}")
        self.end_headers()
        if self.command == "HEAD":
            return
        try:
            with open(p, "rb") as f:
                f.seek(a)
                left = b - a + 1
                while left > 0 and (chunk := f.read(min(1 << 20, left))):
                    self.wfile.write(chunk)
                    left -= len(chunk)
        except ConnectionError:                             # 浏览器换了地方取，前一截不要了
            self.close_connection = True

    do_HEAD = do_GET

    def do_POST(self):
        if not self.trusted():
            return
        n = int(self.headers.get("Content-Length") or 0)
        # 自定义的头：别的网站的页面发不出带它的请求，改不了这里的选择
        if self.headers.get("X-Film") != "1" or n > MAX_BODY:
            return self.send(403, b"{}")
        try:
            body = json.loads(self.rfile.read(n) or b"{}")
            if self.path == "/api/save":
                with edit() as s:
                    merge(s, body)
                return self.json({"ok": True, "rev": str(store.rev())})
            if self.path == "/api/song":
                return self.json(song.apply(body))
            if self.path == "/api/submit":
                with edit() as s:
                    r = feedback.submit(s, str(body.get("v") or ""), bool(body.get("approve_rest")))
                s = load()
                threading.Thread(target=feedback.stills, args=(s, r), daemon=True).start()
                return self.json({"ok": True, "rev": str(store.rev()), "n": r["n"], "waiting": feedback.waiting(), "text": feedback.text(s, r)})
        except (ValueError, TypeError, AttributeError, KeyError, IndexError) as e:
            return self.json({"error": str(e) if self.path == "/api/song" else f"看不懂这个请求：{e}"}, 400)
        self.send(404, b"{}")


class Server(socketserver.ThreadingMixIn, HTTPServer):
    daemon_threads = True
    allow_reuse_address = os.name != "nt"                   # Windows 上它的意思是允许两个程序占同一个端口
    last = 0.0


def running() -> int | None:
    """这个项目的审片页开着的话，它的端口。"""
    from http.client import HTTPConnection, HTTPException
    try:
        port = json.loads(INFO.read_text(encoding="utf-8"))["port"]
        c = HTTPConnection("127.0.0.1", port, timeout=3)
        c.request("GET", "/api/who")
        return port if json.loads(c.getresponse().read()).get("name") == ROOT.name else None
    except (OSError, ValueError, KeyError, HTTPException):
        return None


def serve(port: int, idle: float = 0, say=print) -> None:
    """开着不结束。idle：没人用满这么多分钟自己关（页面开着就一直有人用）；0 是一直开。端口被别的程序占着就往后找。"""
    for p in range(port, port + 40):
        try:
            srv = Server(("127.0.0.1", p), Handler)
            break
        except OSError:
            continue
    else:
        raise SystemExit(f"{port}–{port + 39} 都被占着，用 --port 换一个")
    srv.last = time.time()
    CACHE.mkdir(parents=True, exist_ok=True)
    INFO.write_text(json.dumps({"port": p, "pid": os.getpid()}), encoding="utf-8")
    say(f"http://127.0.0.1:{p}")

    def watch():
        while True:
            time.sleep(20)
            if idle and time.time() - srv.last > idle * 60:
                srv.shutdown()
                return
    threading.Thread(target=watch, daemon=True).start()
    try:
        srv.serve_forever()
    finally:
        INFO.unlink(missing_ok=True)
