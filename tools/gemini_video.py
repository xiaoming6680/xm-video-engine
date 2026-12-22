"""把视频交给 Gemini 分析（官方 REST 接口，只用 Python 标准库）。密钥从 ~/.gemini/key.txt 读（或 GEMINI_KEY_FILE），不打印、不进项目。

  python <引擎>/tools/gemini_video.py --prompt 提问.md \
      --video out/gem/ref_480.mp4:2 -o out/gem/回答.md [--model gemini-3.5-flash]
  python <引擎>/tools/gemini_video.py --list-models

--video 路径:每秒帧数（可多次，按顺序附在提问前面；不写帧数用接口默认的每秒 1 帧）。
上传走 Files API（可续传上传，等文件变成 ACTIVE 再提问）；请求和上传都有超时；出错时打印接口返回的说明。
HTTP 用 curl 发（本机 Python 的 TLS 连 googleapis 会被中途掐断，curl 正常）。
"""
import argparse
import json
import mimetypes
import os
import sys
import time
import subprocess
import tempfile
from pathlib import Path

BASE = "https://generativelanguage.googleapis.com"
TIMEOUT = 600

try:
    sys.stdout.reconfigure(encoding="utf-8")
except AttributeError:
    pass


def key() -> str:
    p = Path(os.environ.get("GEMINI_KEY_FILE", Path.home() / ".gemini" / "key.txt"))
    if not p.is_file():
        sys.exit(f"找不到密钥文件：{p}")
    k = p.read_text(encoding="utf-8-sig").strip()
    if not k:
        sys.exit(f"密钥文件是空的：{p}")
    return k


class _Resp:
    def __init__(self, headers: dict):
        self.headers = headers


def call(url: str, *, data: bytes | Path | None = None, headers: dict | None = None, method: str | None = None, raw: bool = False):
    """HTTP 请求走 curl（本机 Python 的 TLS 连谷歌会被中途掐断，curl 正常）。密钥放进临时的请求头文件，不出现在命令行里。"""
    with tempfile.TemporaryDirectory() as td:
        hf = Path(td) / "h.txt"
        lines = [f"x-goog-api-key: {key()}"] + [f"{k}: {v}" for k, v in (headers or {}).items()]
        hf.write_text("\n".join(lines) + "\n", encoding="utf-8")
        out, dump = Path(td) / "body", Path(td) / "resp_headers"
        cmd = ["curl", "-sS", "-m", str(TIMEOUT), "-H", f"@{hf}", "-D", str(dump), "-o", str(out), "-w", "%{http_code}"]
        if method:
            cmd += ["-X", method]
        if isinstance(data, Path):
            cmd += ["--data-binary", f"@{data}"]
        elif data is not None:
            df = Path(td) / "data"
            df.write_bytes(data)
            cmd += ["--data-binary", f"@{df}"]
        cmd.append(url)
        # 本机到谷歌的 TLS 握手偶尔被掐断（curl 35 / 56 / 7 / 28）：退避重试，最多 5 次
        for attempt in range(6):
            r = subprocess.run(cmd, capture_output=True, text=True)
            if r.returncode not in (7, 28, 35, 56) or attempt == 5:
                break
            print(f"连接中断（curl {r.returncode}），{2 ** attempt * 2} 秒后重试…", file=sys.stderr, flush=True)
            time.sleep(2 ** attempt * 2)  # 重试退避
        if r.returncode != 0:
            sys.exit(f"连不上 Gemini 接口（curl {r.returncode}）：{r.stderr.strip()[:500]}")
        code = int(r.stdout.strip() or 0)
        body = out.read_bytes() if out.exists() else b""
        if code >= 400:
            sys.exit(f"接口返回 {code}：{body.decode('utf-8', 'replace')[:1500]}")
        hdrs = {}
        for line in (dump.read_text(encoding="utf-8", errors="replace").splitlines() if dump.exists() else []):
            if ":" in line:
                k, v = line.split(":", 1)
                hdrs[k.strip().lower()] = v.strip()
        if raw:
            return _Resp(hdrs), body
        return json.loads(body.decode("utf-8") or "{}")


def upload(path: Path) -> dict:
    mime = mimetypes.guess_type(path.name)[0] or "video/mp4"
    size = path.stat().st_size
    r, _ = call(f"{BASE}/upload/v1beta/files", method="POST", raw=True,
                data=json.dumps({"file": {"display_name": path.name}}).encode(),
                headers={"X-Goog-Upload-Protocol": "resumable", "X-Goog-Upload-Command": "start",
                         "X-Goog-Upload-Header-Content-Length": str(size), "X-Goog-Upload-Header-Content-Type": mime,
                         "Content-Type": "application/json"})
    up = r.headers.get("x-goog-upload-url")
    if not up:
        sys.exit("上传没拿到续传地址")
    info = call(up, method="POST", data=path,
                headers={"Content-Length": str(size), "X-Goog-Upload-Offset": "0", "X-Goog-Upload-Command": "upload, finalize"})
    f = info["file"]
    t0 = time.time()
    while f.get("state") == "PROCESSING":
        if time.time() - t0 > TIMEOUT:
            sys.exit(f"{path.name} 处理超时")
        time.sleep(3)  # 轮询文件状态的间隔（接口没有完成通知）
        f = call(f"{BASE}/v1beta/{f['name']}")
    if f.get("state") != "ACTIVE":
        sys.exit(f"{path.name} 处理失败：{f.get('state')}")
    print(f"已上传 {path.name}（{size / 1e6:.1f} MB）", flush=True)
    return f


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--prompt")
    ap.add_argument("--video", action="append", default=[])
    ap.add_argument("--model", default="gemini-2.5-pro")
    ap.add_argument("-o", "--out")
    ap.add_argument("--list-models", action="store_true")
    a = ap.parse_args()
    if a.list_models:
        ms = call(f"{BASE}/v1beta/models?pageSize=200").get("models", [])
        for m in ms:
            if "generateContent" in m.get("supportedGenerationMethods", []):
                print(m["name"].split("/")[-1], "-", m.get("displayName", ""))
        return
    parts = []
    for v in a.video:
        p, _, fps = v.rpartition(":") if v.rsplit(":", 1)[-1].replace(".", "").isdigit() else (v, "", "")
        f = upload(Path(p))
        part = {"file_data": {"mime_type": f.get("mimeType", "video/mp4"), "file_uri": f["uri"]}}
        if fps:
            part["video_metadata"] = {"fps": float(fps)}
        parts.append(part)
    parts.append({"text": Path(a.prompt).read_text(encoding="utf-8")})
    body = {"contents": [{"role": "user", "parts": parts}], "generationConfig": {"temperature": 0.4}}
    t0 = time.time()
    res = call(f"{BASE}/v1beta/models/{a.model}:generateContent", method="POST",
               data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
    text = "".join(p.get("text", "") for c in res.get("candidates", []) for p in c.get("content", {}).get("parts", []))
    if not text:
        sys.exit("没有拿到回答：" + json.dumps(res, ensure_ascii=False)[:1500])
    u = res.get("usageMetadata", {})
    head = f"<!-- 模型 {a.model}；视频 {', '.join(a.video)}；输入 {u.get('promptTokenCount')} tokens，用时 {time.time() - t0:.0f} s -->\n\n"
    if a.out:
        Path(a.out).write_text(head + text, encoding="utf-8")
        print(f"回答已写入 {a.out}（{len(text)} 字）")
    else:
        print(head + text)


if __name__ == "__main__":
    main()
