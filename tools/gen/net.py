"""发请求、下载、重试、给错误分类、密钥打码。只用标准库。

重试的原则：付费的提交（POST）只有确定对方没开工（没连上、没发完、限流、503）才自动重来；发完了却没等到回音的不重来，
可能已经在画、已经扣钱了。查询和下载（GET）随便重来。都有次数上限。
"""
import base64
import binascii
import http.client
import ipaddress
import json
import os
import re
import ssl
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

TRIES, BACKOFF, LONGEST = 4, 2.0, 60.0       # 最多几次；第一次隔几秒，以后翻倍；一次最多等多久
JSON_CAP = 256 << 20                         # 接口回的 JSON 最多这么大（图可能塞在里面）

# 出错的种类 → 怎么说、怎么办
KINDS = {
    "refused": ("提示词被拒", "换个说法再跑（人名、品牌、血腥、暴露这类词最容易被拒）；参考图也会被查"),
    "quota": ("没额度", "去这家的后台充值或等额度恢复，或者用 --provider 换一家"),
    "auth": ("密钥不对", "检查环境变量里的密钥：有没有过期、是不是这个地区的、有没有开通这个模型"),
    "limit": ("限流", "过一会儿再跑，或者把 --jobs 调小"),
    "network": ("网络", "检查网络和代理再跑"),
    "timeout": ("超时", "再跑一遍；有任务号的会接着等，不重新提交"),
    "params": ("参数不对", "看日志里对方说的是哪个字段，在 assets/gen.json 里改这一家的设置"),
    "server": ("对方出错", "过一会儿再跑；一直这样就换一家"),
    "result": ("出来的东西不对", "看日志；提示词改清楚些再跑"),
    "local": ("这边的问题", "照上面说的改好再跑"),
}


class GenError(Exception):
    """一张没出成。kind 是 KINDS 里的种类，str(e) 是能直接给人看的原因，todo 是怎么办（不写就用这一类的）。"""

    def __init__(self, kind: str, why: str, todo: str = ""):
        super().__init__(clean(why))
        self.kind, self.todo = kind, todo or KINDS[kind][1]


# ---------------------------------------------------------------- 打码
SECRETS: set[str] = set()                    # 用过的密钥，写日志、报错之前都要抹掉


def clean(text: str) -> str:
    for s in SECRETS:
        text = text.replace(s, "***")
    return re.sub(r"(?i)\b(bearer\s+)[\w.~+/=-]{8,}", r"\1***", text)


def show_headers(headers: dict) -> dict:
    """写日志用：只有这几个头原样写，别的一律打码。"""
    plain = ("content-type", "accept", "user-agent")
    return {k: v if k.lower() in plain or k.lower().startswith("x-modelscope") or k.lower() == "x-enable-watermark" else "***" for k, v in headers.items()}


def show_url(url: str) -> str:
    """去掉问号后面的：下载链接的签名在那里。"""
    return url.split("?")[0] + ("?…" if "?" in url else "")


def show(x):
    """写日志用：把塞在 JSON 里的图换成大小，链接去掉签名。"""
    if isinstance(x, dict):
        return {k: show(v) for k, v in x.items()}
    if isinstance(x, list):
        return [show(v) for v in x]
    if isinstance(x, str) and re.match(r"https?://\S+$", x):
        return show_url(x)
    if isinstance(x, str) and len(x) > 400 and (x.startswith("data:") or not re.search(r"[^\w+/=-]", x[:400])):
        return f"<{len(x) * 3 // 4 // 1024} KB>"
    return x


# ---------------------------------------------------------------- 分类
REFUSED = re.compile(r"sensitive|moderat|content.?(policy|filter)|safety|violat|inappropriate|data.?inspection|涉敏|敏感|违规|不合规|\b(1026|1027|1046)\b", re.I)
QUOTA = re.compile(r"insufficient.?(quota|balance|fund|credit)|balance|overdue|arrear|billing|exhausted|quota.?exceeded|SetLimitExceeded|余额|欠费|额度|积分不足|\b(1008|2053|2056|2067)\b", re.I)


def message(text: str) -> str:
    """从对方回的错误里挑出给人看的那句。"""
    try:
        x = json.loads(text)
    except ValueError:
        x = None
    found = []

    def walk(o):
        if isinstance(o, dict):
            for k, v in o.items():
                if k.lower() in ("code", "type", "message", "msg", "status_msg", "detail", "exception_message") and isinstance(v, (str, int)) and v not in ("", "error", 0):
                    found.append(str(v))
                else:
                    walk(v)
        elif isinstance(o, list):
            for v in o[:4]:
                walk(v)
    walk(x)
    return clean("；".join(dict.fromkeys(found)) or re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", text)).strip() or "没说原因")[:300]


def classify(status: int, text: str) -> GenError:
    why = message(text)
    if status == 402:
        kind = "quota"
    elif REFUSED.search(why):
        kind = "refused"
    elif QUOTA.search(why):
        kind = "quota"
    elif status == 429:
        kind = "limit"
    elif status in (401, 403):
        kind = "auth"
    else:
        kind = "server" if status >= 500 or status == 200 else "params"
    return GenError(kind, why if status == 200 else f"HTTP {status}：{why}")


# ---------------------------------------------------------------- 发请求
def loopback(host: str | None) -> bool:
    try:
        return host == "localhost" or ipaddress.ip_address(host or "").is_loopback
    except ValueError:
        return False


class _Redirect(urllib.request.HTTPRedirectHandler):
    """跳到别的主机时不带密钥（urllib 默认会带）；提交不跟着跳。"""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if req.get_method() == "POST" or urllib.parse.urlsplit(newurl).scheme not in ("http", "https"):
            return None
        new = super().redirect_request(req, fp, code, msg, headers, newurl)
        if new and urllib.parse.urlsplit(newurl).netloc != urllib.parse.urlsplit(req.full_url).netloc:
            new.headers = {k: v for k, v in new.headers.items() if k.lower() in ("accept", "user-agent")}
        return new


def _open(req: urllib.request.Request, timeout: float):
    u = urllib.parse.urlsplit(req.full_url)
    if u.scheme not in ("http", "https") or not u.hostname:
        raise GenError("result", f"地址不是 http / https：{show_url(req.full_url)[:120]}")
    direct = [urllib.request.ProxyHandler({})] if loopback(u.hostname) else []     # 本机的服务不走代理
    return urllib.request.build_opener(_Redirect, *direct).open(req, timeout=timeout)


def _wait(header: str | None, n: int) -> float:
    try:
        return max(0.0, float(header))
    except (TypeError, ValueError):
        return min(LONGEST, BACKOFF * 2 ** n)


def fetch(method: str, url: str, headers: dict | None = None, data: bytes | None = None, timeout: float = 60, log=lambda s: None, sink=None, cap: int = JSON_CAP) -> bytes:
    """发一次请求（带重试），返回内容；给了 sink（路径）就写进文件，返回空。cap 是大小上限，timeout 是没动静多久算断，总时长最多 10 倍。"""
    headers = {"User-Agent": "video-engine-gen", **(headers or {})}
    log(f"{method} {show_url(url)}  {json.dumps(show_headers(headers), ensure_ascii=False)}")
    for n in range(TRIES):
        hint = None
        try:
            with _open(urllib.request.Request(url, data=data, headers=headers, method=method), timeout) as r:
                return _read(r, sink, cap, time.monotonic() + timeout * 10)
        except urllib.error.HTTPError as e:
            with e:
                err = classify(e.code, e.read(1 << 16).decode("utf-8", "replace"))
            hint = e.headers.get("Retry-After")
            again = err.kind == "limit" or e.code == 503 or (method == "GET" and e.code >= 500)
        except urllib.error.URLError as e:                                    # 没连上或没发完：对方没开工，重来不会多扣钱
            err = GenError("network", f"连不上 {urllib.parse.urlsplit(url).netloc}：{e.reason}")
            again = not isinstance(e.reason, ssl.SSLCertVerificationError) and not (isinstance(e.reason, ConnectionRefusedError) and loopback(urllib.parse.urlsplit(url).hostname))
        except (TimeoutError, ConnectionError, http.client.HTTPException, ssl.SSLError) as e:
            err = GenError("timeout" if isinstance(e, TimeoutError) else "network", f"发出去了，没等到回音（{type(e).__name__}）" + ("。可能已经在画、已经扣了额度，所以没有自动重来" if method == "POST" else ""))
            again = method == "GET"
        wait = _wait(hint, n)
        log(f"  {err}" + (f"  → {wait:g} 秒后重试" if again and n + 1 < TRIES and wait <= LONGEST else ""))
        if not again or n + 1 == TRIES or wait > LONGEST:
            raise err
        time.sleep(wait)                                                      # 有意的：限流、断线后退一步再试
    raise AssertionError("到不了这里")


def _read(r, sink, cap: int, end: float) -> bytes:
    out = open(sink, "wb") if sink else None
    got, parts = 0, []
    try:
        while chunk := r.read(1 << 16):
            got += len(chunk)
            if got > cap:
                raise GenError("result", f"对方回的东西超过 {cap >> 20} MB，不要了", "真要这么大的，在 assets/gen.json 里给这一家写 max_mb")
            if time.monotonic() > end:
                raise TimeoutError
            out.write(chunk) if out else parts.append(chunk)
    finally:
        if out:
            out.close()
    return b"".join(parts)


def ask(method: str, url: str, headers: dict, body=None, timeout: float = 60, log=lambda s: None):
    """发 JSON、收 JSON。body 是 dict，或 (Content-Type, bytes)。"""
    data = None
    if body is not None:
        kind, data = body if isinstance(body, tuple) else ("application/json", json.dumps(body, ensure_ascii=False).encode())
        headers = {**headers, "Content-Type": kind}
    raw = fetch(method, url, headers, data, timeout, log).decode("utf-8", "replace")
    try:
        x = json.loads(raw)
    except ValueError:
        raise GenError("server", f"回来的不是 JSON：{raw[:160]}") from None
    log("  ← " + clean(json.dumps(show(x), ensure_ascii=False))[:2000])
    return x


def multipart(fields: dict, files: list[tuple[str, str, bytes]]) -> tuple[str, bytes]:
    """表单上传：fields 是普通字段，files 是 (字段名, 文件名, 内容)。返回 (Content-Type, 请求体)。"""
    b = binascii.hexlify(os.urandom(16)).decode()
    out = [f'--{b}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v if isinstance(v, str) else json.dumps(v)}\r\n'.encode() for k, v in fields.items()]
    for field, name, data in files:
        safe = re.sub(r'[^\w.-]', "_", name, flags=re.A)
        out += [f'--{b}\r\nContent-Disposition: form-data; name="{field}"; filename="{safe}"\r\nContent-Type: application/octet-stream\r\n\r\n'.encode(), data, b"\r\n"]
    return f"multipart/form-data; boundary={b}", b"".join(out) + f"--{b}--\r\n".encode()


def save(value: str, dst: Path, cap: int, timeout: float, log) -> None:
    """接口给的结果存成文件：链接就下载（不带密钥），data: 或纯 base64 就解开。"""
    dst.parent.mkdir(parents=True, exist_ok=True)
    if re.match(r"https?://", value):
        fetch("GET", value, timeout=timeout, log=log, sink=dst, cap=cap)
        return
    if "://" in value[:20]:
        raise GenError("result", f"结果的地址不是 http / https：{value[:60]}")
    try:
        data = base64.b64decode(value.split(",", 1)[-1] if value.startswith("data:") else value, validate=True)
    except (ValueError, binascii.Error):
        raise GenError("result", f"结果既不是链接也不是 base64：{value[:60]}") from None
    if len(data) > cap:
        raise GenError("result", f"结果超过 {cap >> 20} MB，不要了")
    dst.write_bytes(data)
