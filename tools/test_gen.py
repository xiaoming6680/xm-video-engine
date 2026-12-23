"""tools/gen.py 和 tools/codex_gen.py 的测试：接口全是本机起的假服务器，不联外网、不碰真的 Codex、不花钱。

  python -m unittest tools/test_gen.py
"""
import base64
import contextlib
import io
import json
import os
import re
import runpy
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

import numpy as np
from PIL import Image

TOOLS = Path(__file__).resolve().parent
sys.path.insert(0, str(TOOLS))
from gen import adapters, cli, config, image, net, spec  # noqa: E402

SECRET = "sk-test-SECRET-1234567890"
PRESET = {k: v for k, v in json.loads((TOOLS / "gen_providers.json").read_text(encoding="utf-8")).items() if not k.startswith("_")}
FAKE_KEY = '''import numpy as np
def ground(im):
    return np.median(im[:4].reshape(-1, 3), axis=0)
def key(im, bg, grow=0.0):
    if bg.max() - bg.min() < 0.35:
        raise SystemExit("底色不够纯")
    a = (np.abs(im - bg).max(2) > 0.2).astype(np.float32)
    return (np.dstack([im, a]) * 255 + 0.5).astype(np.uint8)
'''


def png(w=192, h=108, bg=(20, 30, 40), alpha=False, fmt="PNG"):
    """一块底色，中间一个红方块。alpha：底是透明的。"""
    im = np.full((h, w, 4), (*bg, 0 if alpha else 255), np.uint8)
    im[h // 4:h * 3 // 4, w // 4:w * 3 // 4] = (200, 30, 30, 255)
    b = io.BytesIO()
    Image.fromarray(im).convert("RGBA" if alpha else "RGB").save(b, fmt)
    return b.getvalue()


class Fake:
    """假服务器：on("POST", "/路径", 回什么)。回的可以是 dict、bytes、(状态码, 头, 内容)、函数(请求)，或一个列表（依次回，最后一个一直用）。"""

    def __init__(self):
        self.routes, self.seen = {}, []
        fake = self

        class H(BaseHTTPRequestHandler):
            def go(self):
                body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
                path = self.path.split("?")[0]
                req = {"method": self.command, "path": path, "url": self.path, "headers": dict(self.headers), "body": body}
                if (self.headers.get("Content-Type") or "").startswith("application/json"):
                    req["json"] = json.loads(body)
                fake.seen.append(req)
                r = fake.routes.get((self.command, path), (404, {}, {"error": {"message": f"没有 {path}"}}))
                if isinstance(r, list):
                    r = r.pop(0) if len(r) > 1 else r[0]
                if callable(r):
                    r = r(req)
                status, headers, out = r if isinstance(r, tuple) else (200, {}, r)
                out = json.dumps(out).encode() if isinstance(out, (dict, list)) else out
                with contextlib.suppress(ConnectionError):       # 测超时的时候，对面已经走了
                    self.send_response(status)
                    for k, v in {"Content-Length": str(len(out)), **headers}.items():
                        self.send_header(k, v)
                    self.end_headers()
                    self.wfile.write(out)

            do_GET = do_POST = go

            def log_message(self, *a):
                pass
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.server.daemon_threads = True
        self.url = f"http://127.0.0.1:{self.server.server_port}"
        threading.Thread(target=self.server.serve_forever, args=(0.02,), daemon=True).start()

    def on(self, method, path, reply):
        self.routes[method, path] = reply

    def hits(self, method, path):
        return [r for r in self.seen if (r["method"], r["path"]) == (method, path)]

    def close(self):
        self.server.shutdown()
        self.server.server_close()


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="出图!")     # 路径带中文和 !
        self.d, old = Path(self.tmp.name).resolve(), os.getcwd()
        (self.d / "assets").mkdir()
        self.addCleanup(self.tmp.cleanup)
        self.addCleanup(os.chdir, old)
        os.chdir(self.d)
        keys = {v["key_env"] for v in PRESET.values() if v.get("key_env")} | {"BAILIAN_WORKSPACE_ID", "CODEX_EXE"}
        env = {k: v for k, v in os.environ.items() if k not in keys}
        env.update(LOCALAPPDATA=str(self.d / "没有"), PATH=str(self.d / "没有"), PYTHONUTF8="1")     # 找不到真的 Codex
        (self.d / "key.py").write_text(FAKE_KEY, encoding="utf-8")
        net.SECRETS.clear()
        for p in (mock.patch.dict(os.environ, env, clear=True), mock.patch.object(net, "BACKOFF", 0.01), mock.patch.object(image, "KEY", self.d / "key.py")):
            p.start()
            self.addCleanup(p.stop)
        self.web = Fake()
        self.addCleanup(self.web.close)

    def write(self, items, providers=None, default=""):
        (self.d / "assets/prompts.json").write_text(json.dumps(items, ensure_ascii=False), encoding="utf-8")
        if providers or default:
            (self.d / "assets/gen.json").write_text(json.dumps({"default": default, "providers": providers or {}}, ensure_ascii=False), encoding="utf-8")

    def go(self, *args, code=0, key=None, main=cli.main):
        """在这个进程里跑一次命令，返回打印的字。每次都查一遍：密钥没有漏到输出和任何文件里。"""
        if key:
            os.environ[key] = SECRET
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            try:
                main(list(args))
                got = 0
            except SystemExit as e:
                got = e.code if isinstance(e.code, int) else 0 if e.code is None else f"退出：{e.code}"
                out.write("" if isinstance(e.code, int) else str(e.code))
        text = out.getvalue()
        self.assertEqual(got if isinstance(got, int) else "说明", code, text)
        self.assertNotIn(SECRET, text)
        for f in self.d.rglob("*"):
            if f.is_file():
                self.assertNotIn(SECRET.encode(), f.read_bytes(), f)
        return text

    def local(self, name, **more):
        """自带的某一家，只把地址换成假服务器。"""
        return {name: {"base_url": self.web.url, "every": 0.01, **more}}

    def file(self, rel, data):
        p = self.d / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(data)
        return p

    def look(self, rel):
        with Image.open(self.d / rel) as im:
            im.load()
            return im

    def log(self, name):
        return (self.d / f"assets/_gen/{name}.log").read_text(encoding="utf-8")


class OpenAIImages(Base):
    def test_ark(self):
        """参考图、透明底、关水印、按范围改尺寸；下载结果时不带密钥。"""
        self.file("assets/ref.png", png())
        self.write({"_style": "flat ink.", "a": {"out": "assets/a.png", "prompt": "a cat", "ref": "assets/ref.png", "size": "Wide 16:9, 960x540.", "transparent": True, "options": {"seed": 7}}}, self.local("ark"))
        self.web.on("POST", "/images/generations", {"data": [{"url": f"{self.web.url}/r.png?sign=abc"}]})
        self.web.on("GET", "/r.png", png(alpha=True))
        out = self.go(key="ARK_API_KEY")
        self.assertIn("环境变量里有 ARK_API_KEY", out)
        self.assertIn("这次出 1 项", out)
        b = self.web.hits("POST", "/images/generations")[0]
        self.assertEqual(b["headers"]["Authorization"], f"Bearer {SECRET}")
        j = b["json"]
        self.assertEqual({k: j[k] for k in ("model", "prompt", "size", "background", "output_format", "watermark", "seed")},
                         {"model": "doubao-seedream-5-5-261028", "prompt": "a cat flat ink.", "size": "1280x720", "background": "transparent", "output_format": "png", "watermark": False, "seed": 7})
        self.assertEqual(j["image"], ["data:image/png;base64," + base64.b64encode(png()).decode()])
        self.assertNotIn("Authorization", self.web.hits("GET", "/r.png")[0]["headers"])
        self.assertEqual(self.look("assets/a.png").mode, "RGBA")
        self.assertNotIn("sign=abc", self.log("a"))
        self.assertIn('"Authorization": "***"', self.log("a"))
        n = len(self.web.seen)
        self.assertIn("都有了", self.go())
        self.assertEqual(len(self.web.seen), n, "已经有的又出了一遍")

    def test_openai_edit_base64_and_format(self):
        """有参考图走 /images/edits；宽高凑成 16 的倍数；回 base64；out 是 jpg 就转成 jpg。"""
        self.file("assets/ref.jpg", png(fmt="JPEG"))
        self.write({"a": {"out": "assets/a.jpg", "edit": "make it night. Save it as assets/a.jpg", "ref": ["assets/ref.jpg", "https://example.com/x.png"], "size": "1920x1080"}}, self.local("openai"))
        self.web.on("POST", "/images/edits", {"data": [{"b64_json": base64.b64encode(png()).decode()}]})
        self.go(key="OPENAI_API_KEY")
        j = self.web.hits("POST", "/images/edits")[0]["json"]
        self.assertEqual((j["size"], j["prompt"], j["images"][1]), ("1920x1088", "make it night.", {"image_url": "https://example.com/x.png"}))
        self.assertTrue(j["images"][0]["image_url"].startswith("data:image/jpeg;base64,"))
        self.assertEqual(self.look("assets/a.jpg").format, "JPEG")

    def test_multipart(self):
        self.file("assets/ref.png", png())
        self.write({"a": {"out": "a.png", "edit": "变成夜里", "ref": "assets/ref.png"}},
                   {"mine": {"type": "openai_images", "base_url": self.web.url, "key_env": "MY_KEY", "model": "m", "refs": {"max": 4, "upload": "image[]"}, "with_refs": {"path": "/images/edits"}}})
        self.web.on("POST", "/images/edits", {"data": [{"b64_json": base64.b64encode(png()).decode()}]})
        self.go(key="MY_KEY")
        r = self.web.hits("POST", "/images/edits")[0]
        self.assertTrue(r["headers"]["Content-Type"].startswith("multipart/form-data; boundary="))
        self.assertIn(b'name="image[]"; filename="ref.png"', r["body"])
        self.assertIn(png(), r["body"])
        self.assertIn('name="prompt"\r\n\r\n变成夜里\r\n'.encode(), r["body"])

    def test_with_refs_swaps_model(self):
        """硅基流动：没有参考图用固定的几种尺寸；有参考图换成改图的型号，不带尺寸。"""
        self.file("r.png", png())
        self.write({"a": {"out": "a.png", "prompt": "x", "size": "1920x1080"}, "b": {"out": "b.png", "edit": "y", "ref": "r.png", "size": "1920x1080"}}, self.local("siliconflow"))
        self.web.on("POST", "/images/generations", {"images": [{"url": f"{self.web.url}/r.png"}]})
        self.web.on("GET", "/r.png", png())
        self.go(key="SILICONFLOW_API_KEY")
        a, b = sorted((r["json"] for r in self.web.hits("POST", "/images/generations")), key=lambda j: "images" in j)
        self.assertEqual((a["model"], a["image_size"]), ("Qwen/Qwen-Image", "1664x928"))
        self.assertEqual((b["model"], "image_size" in b, list(b["images"][0])), ("Qwen/Qwen-Image-Edit-2509", False, ["url"]))
        self.assertEqual(self.web.seen[0]["headers"]["X-Enable-Watermark"], "0")

    def test_error_inside_200(self):
        """HTTP 200，但那一张写着没过审。"""
        self.write({"a": {"out": "a.png", "prompt": "x"}}, self.local("minimax"))
        self.web.on("POST", "/images/generations", {"data": [{"error": {"code": "1026", "message": "prompt failed content safety check"}}]})
        out = self.go(code=1, key="MINIMAX_API_KEY")
        self.assertIn("a（提示词被拒）", out)
        self.assertIn("换个说法", out)

    def test_not_an_image(self):
        """回来的是网页：不留在 out，下次还会重出。"""
        self.write({"a": {"out": "a.png", "prompt": "x"}}, self.local("ark"))
        self.web.on("POST", "/images/generations", {"data": [{"url": f"{self.web.url}/r.png"}]})
        self.web.on("GET", "/r.png", b"<html>expired</html>")
        self.assertIn("不是图", self.go(code=1, key="ARK_API_KEY"))
        self.assertFalse((self.d / "a.png").exists())

    def test_result_address_and_size_limits(self):
        for url, cap, say in ((f"{self.web.url}/big", 1, "超过 1 MB"), ("file:///C:/Windows/win.ini", 1, "不是 http"), ("ftp://127.0.0.1/x", 1, "不是 http")):
            self.write({"a": {"out": "a.png", "prompt": "x"}}, self.local("ark", max_mb=cap))
            self.web.on("POST", "/images/generations", {"data": [{"url": url}]})
            self.web.on("GET", "/big", b"x" * (3 << 20))
            self.assertIn(say, self.go(code=1, key="ARK_API_KEY"))
            self.assertFalse((self.d / "a.png").exists())


class Tasks(Base):
    def kling(self, **more):
        self.write({"a": {"out": "a.png", "prompt": "x", "size": "1920x1080", "ref": "r.png"}}, self.local("kling", **more))
        self.file("r.png", png())
        self.web.on("POST", "/image-generation/kling-4.0", {"code": 0, "data": {"id": "t1", "status": "submitted"}})

    def test_submit_then_poll(self):
        self.kling()
        done = {"data": [{"id": "t1", "status": "succeeded", "outputs": [{"type": "image", "url": f"{self.web.url}/r.png"}]}]}
        self.web.on("GET", "/tasks", [{"data": [{"id": "t1", "status": "processing"}]}, (503, {}, {"message": "busy"}), done])
        self.web.on("GET", "/r.png", png())
        self.go(key="KLING_API_KEY")
        j = self.web.hits("POST", "/image-generation/kling-4.0")[0]["json"]
        self.assertEqual(j["settings"]["aspect_ratio"], "16:9")
        self.assertEqual(j["contents"], [{"type": "prompt", "text": "x"}, {"type": "refer_image", "url": base64.b64encode(png()).decode(), "id": "ref1"}])
        self.assertEqual([r["url"] for r in self.web.hits("GET", "/tasks")], ["/tasks?task_ids=t1"] * 3)
        self.assertFalse(list((self.d / "assets/_gen").glob("*.task.json")))

    def test_resume(self):
        """等到一半超时：再跑一遍接着等同一个任务，不重新提交；提示词改了才重新提交。"""
        self.kling(timeout=0.2)
        self.web.on("GET", "/tasks", {"data": [{"id": "t1", "status": "processing"}]})
        self.assertIn("接着等，不会重新提交", self.go(code=1, key="KLING_API_KEY"))
        self.web.on("GET", "/tasks", {"data": [{"id": "t1", "status": "succeeded", "outputs": [{"url": f"{self.web.url}/r.png"}]}]})
        self.web.on("GET", "/r.png", png())
        self.go()
        self.assertEqual(len(self.web.hits("POST", "/image-generation/kling-4.0")), 1)
        (self.d / "a.png").unlink()
        self.go()
        self.assertEqual(len(self.web.hits("POST", "/image-generation/kling-4.0")), 2)

    def test_task_failed_and_no_id(self):
        self.kling()
        self.web.on("GET", "/tasks", {"data": [{"id": "t1", "status": "failed", "message": "内容违规"}]})
        self.assertIn("a（提示词被拒）", self.go(code=1, key="KLING_API_KEY"))
        self.web.on("POST", "/image-generation/kling-4.0", {"code": 1102, "message": "account balance not enough"})
        self.assertIn("a（没额度）", self.go(code=1))

    def test_flux_polling_url(self):
        """查询地址是对方给的：在它自己那边才带密钥过去。"""
        self.write({"a": {"out": "a.png", "prompt": "x", "size": "1920x1080"}}, self.local("flux"))
        self.web.on("POST", "/v1/flux-3.1-image", {"id": "1", "polling_url": f"{self.web.url}/poll?id=1"})
        self.web.on("GET", "/poll", [{"status": "Pending"}, {"status": "Ready", "result": {"sample": f"{self.web.url}/r.png"}}])
        self.web.on("GET", "/r.png", png())
        self.go(key="BFL_API_KEY")
        r = self.web.hits("POST", "/v1/flux-3.1-image")[0]
        self.assertEqual({k.lower(): v for k, v in r["headers"].items()}["x-key"], SECRET)
        self.assertEqual(r["json"], {"prompt": "x", "width": 1920, "height": 1080, "output_format": "png"})
        (self.d / "a.png").unlink()
        other = Fake()
        self.addCleanup(other.close)
        self.web.on("POST", "/v1/flux-3.1-image", {"id": "1", "polling_url": f"{other.url}/poll"})
        self.assertIn("没有把密钥发过去", self.go(code=1))
        self.assertEqual(other.seen, [])

    def test_modelscope(self):
        self.write({"a": {"out": "a.png", "prompt": "x", "size": "1920x1080"}}, self.local("modelscope"))
        self.web.on("POST", "/v1/images/generations", {"task_id": "9"})
        self.web.on("GET", "/v1/tasks/9", {"task_status": "SUCCEED", "output_images": [f"{self.web.url}/r.png"]})
        self.web.on("GET", "/r.png", png())
        self.go(key="MODELSCOPE_API_TOKEN")
        r, q = self.web.hits("POST", "/v1/images/generations")[0], self.web.hits("GET", "/v1/tasks/9")[0]
        self.assertEqual(r["json"], {"model": "Qwen/Qwen-Image", "prompt": "x", "size": "1664x944"})
        h = {k.lower(): v for k, v in r["headers"].items()}
        self.assertEqual(h["x-modelscope-async-mode"], "true")
        self.assertEqual({k.lower(): v for k, v in q["headers"].items()}["x-modelscope-task-type"], "image_generation")

    def test_sync_and_other_kinds(self):
        """不写 poll 就是一次拿到；声音、三维照样走。"""
        self.write({"v": {"out": "v.mp3", "kind": "audio", "prompt": "你好"}, "m": {"out": "m.glb", "kind": "model3d", "prompt": "a cup"}},
                   {"mine": {"type": "http_task", "kinds": ["audio", "model3d"], "submit": f"{self.web.url}/make", "body": {"text": "{prompt}"}, "result": ["file"], "key_env": "MY_KEY"}})
        self.web.on("POST", "/make", lambda r: {"file": base64.b64encode(b"ID3sound" if r["json"]["text"] == "你好" else b"glTFmodel").decode()})
        self.go(key="MY_KEY")
        self.assertEqual(((self.d / "v.mp3").read_bytes(), (self.d / "m.glb").read_bytes()), (b"ID3sound", b"glTFmodel"))

    def test_video_first_frame(self):
        """图和视频写在一份清单里：--provider 只管它能出的那种；视频的参考图是首帧，等图出好才提交。"""
        self.write({"_style": "Ink.", "v": {"out": "v.mp4", "kind": "video", "prompt": "pan left", "ref": "a.png", "options": {"duration": 6}}, "a": {"out": "a.png", "prompt": "x"}},
                   {**self.local("minimax-video"), **self.local("ark")})
        self.web.on("POST", "/images/generations", {"data": [{"url": f"{self.web.url}/r.png"}]})
        self.web.on("GET", "/r.png", png())
        self.web.on("POST", "/v2/video_generation", {"task_id": "7"})
        self.web.on("GET", "/v2/query/video_generation/7", {"task": {"status": "succeeded", "content": {"url": f"{self.web.url}/v.mp4"}}})
        self.web.on("GET", "/v.mp4", b"\0\0\0\x18ftypmp42")
        os.environ["ARK_API_KEY"] = SECRET
        self.go("--provider", "ark", key="MINIMAX_API_KEY")
        j = self.web.hits("POST", "/v2/video_generation")[0]["json"]
        self.assertEqual((j["duration"], j["ratio"], j["content"][0]["text"], j["content"][1]["role"]), (6, "adaptive", "pan left", "first_frame"))
        self.assertTrue((self.d / "v.mp4").read_bytes().startswith(b"\0\0\0\x18ftyp"))


class Trouble(Base):
    def ark(self, n=1, **more):
        self.write({f"a{i}": {"out": f"a{i}.png", "prompt": "x"} for i in range(n)}, self.local("ark", **more))
        os.environ["ARK_API_KEY"] = SECRET
        self.web.on("GET", "/r.png", png())
        return {"data": [{"url": f"{self.web.url}/r.png"}]}

    def test_rate_limit_retries_then_gives_up(self):
        good = self.ark()
        self.web.on("POST", "/images/generations", [(429, {"Retry-After": "0"}, {"error": {"code": "RateLimitExceeded", "message": "slow down"}}), (503, {}, {"message": "overloaded"}), good])
        self.go()
        self.assertEqual(len(self.web.hits("POST", "/images/generations")), 3)
        (self.d / "a0.png").unlink()
        self.web.seen.clear()
        self.web.on("POST", "/images/generations", (429, {}, {"error": {"code": "RateLimitExceeded", "message": "slow down"}}))
        self.assertIn("a0（限流）", self.go(code=1))
        self.assertEqual(len(self.web.seen), net.TRIES)
        self.web.seen.clear()
        self.web.on("POST", "/images/generations", (429, {"Retry-After": "3600"}, {"message": "slow down"}))
        self.go(code=1)
        self.assertEqual(len(self.web.seen), 1, "要等一小时的不该干等")

    def test_paid_request_is_not_sent_twice(self):
        """发出去了没等到回音、对方报 500：可能已经扣钱，不自动重来。"""
        self.ark(timeout=0.3)
        self.web.on("POST", "/images/generations", lambda r: time.sleep(1) or {})
        out = self.go(code=1)
        self.assertIn("a0（超时）", out)
        self.assertIn("没有自动重来", out)
        self.web.on("POST", "/images/generations", (500, {}, {"message": "internal"}))
        self.assertIn("a0（对方出错）", self.go(code=1))
        self.assertEqual(len(self.web.seen), 2)

    def test_no_connection(self):
        self.ark()
        self.web.close()
        self.assertIn("a0（网络）", self.go(code=1))

    def test_quota_and_auth_stop_the_rest(self):
        """没额度、密钥不对：同一家后面的不再白试；对方把密钥原样念出来也要打码。"""
        for status, body, say in ((402, {"error": {"message": "insufficient balance"}}, "没额度"), (429, {"error": {"code": "insufficient_quota", "message": "check your billing"}}, "没额度"),
                                  (401, {"error": {"message": f"Incorrect API key provided: {SECRET}"}}, "密钥不对")):
            self.web.seen.clear()
            self.ark(4)
            self.web.on("POST", "/images/generations", (status, {}, body))
            out = self.go("--jobs", "1", code=1)
            self.assertEqual(len(self.web.seen), 1, say)
            self.assertIn("4 项没出成", out)
            self.assertIn(f"a3（{say}）ark 前面已经{say}，这张没再试", out)

    def test_one_failure_does_not_stop_others(self):
        good = self.ark(3)
        self.web.on("POST", "/images/generations", [(400, {}, {"error": {"code": "InputTextSensitiveContentDetected", "message": "may contain sensitive information"}}), good])
        out = self.go("--jobs", "1", code=1)
        self.assertIn("1 项没出成", out)
        self.assertIn("a0（提示词被拒）", out)
        self.assertTrue((self.d / "a1.png").exists() and (self.d / "a2.png").exists())

    def test_classify(self):
        for status, text, kind in ((400, '{"error":{"code":"InvalidParameter","message":"size is wrong"}}', "params"), (403, '{"message":"no permission: insufficient scope"}', "auth"),
                                   (403, '{"error":{"code":"AccountOverdueError","message":"overdue balance"}}', "quota"), (502, "<html><b>Bad gateway</b></html>", "server"),
                                   (400, '{"base_resp":{"status_code":1026,"status_msg":"输入内容涉敏 (1026)"}}', "refused")):
            self.assertEqual(net.classify(status, text).kind, kind, text)

    def test_redirect_drops_key(self):
        other = Fake()
        self.addCleanup(other.close)
        other.on("GET", "/r", b"ok")
        self.web.on("GET", "/r", (302, {"Location": f"{other.url}/r"}, b""))
        self.assertEqual(net.fetch("GET", f"{self.web.url}/r", {"Authorization": f"Bearer {SECRET}", "x-key": SECRET}), b"ok")
        self.assertFalse({"authorization", "x-key"} & {k.lower() for k in other.seen[0]["headers"]})

    def test_odd_key(self):
        """密钥里夹着换行：不能把它带进报错。"""
        self.ark()
        os.environ["ARK_API_KEY"] = SECRET[:12] + "\n" + SECRET[12:]
        out = self.go(code=1)
        self.assertIn("夹着空格、换行", out)
        self.assertNotIn(SECRET[12:], out)


class Comfy(Base):
    FLOW = {"3": {"class_type": "KSampler", "inputs": {"seed": 1, "steps": 20}}, "5": {"class_type": "EmptyLatentImage", "inputs": {"width": 1, "height": 1, "batch_size": 1}},
            "6": {"class_type": "CLIPTextEncode", "inputs": {"text": ""}}, "9": {"class_type": "SaveImage", "inputs": {"filename_prefix": "{keep}"}}}

    def setup_flow(self, item=None, **more):
        self.write({"a": {"out": "a.png", "prompt": "a cat", "size": "1920x1080", **(item or {})}},
                   self.local("comfyui", workflow="assets/t2i.json", map={"prompt": "6.text", "w": "5.width", "h": "5.height", "seed": "3.seed"}, **more), default="comfyui")
        (self.d / "assets/t2i.json").write_text(json.dumps(self.FLOW), encoding="utf-8")
        self.web.on("POST", "/prompt", {"prompt_id": "p1", "number": 1, "node_errors": {}})
        self.web.on("GET", "/queue", {"queue_running": [[0, "p1", {}]], "queue_pending": []})
        self.web.on("GET", "/view", png())

    def done(self, **out):
        return {"p1": {"status": {"status_str": "success", "completed": True}, "outputs": out or {"9": {"images": [{"filename": "t.png", "subfolder": "", "type": "temp"}, {"filename": "o.png", "subfolder": "s", "type": "output"}]}}}}

    def test_text_to_image(self):
        self.setup_flow()
        self.web.on("GET", "/history/p1", [{}, {}, self.done()])
        self.go()
        flow = self.web.hits("POST", "/prompt")[0]["json"]["prompt"]
        self.assertEqual((flow["6"]["inputs"]["text"], flow["5"]["inputs"]["width"], flow["5"]["inputs"]["height"]), ("a cat", 1920, 1080))
        self.assertNotEqual(flow["3"]["inputs"]["seed"], 1)
        self.assertEqual(flow["9"]["inputs"]["filename_prefix"], "{keep}")
        self.assertEqual(self.web.hits("GET", "/view")[0]["url"], "/view?filename=o.png&subfolder=s&type=output")

    def test_reference_image(self):
        self.file("r.png", png())
        self.setup_flow({"ref": "r.png"}, with_refs={"workflow": "assets/i2i.json", "map": {"refs": ["10.image"]}})
        (self.d / "assets/i2i.json").write_text(json.dumps({**self.FLOW, "10": {"class_type": "LoadImage", "inputs": {"image": ""}}}), encoding="utf-8")
        self.web.on("POST", "/upload/image", {"name": "up.png", "subfolder": "sub", "type": "input"})
        self.web.on("GET", "/history/p1", self.done())
        self.go()
        self.assertIn(png(), self.web.hits("POST", "/upload/image")[0]["body"])
        self.assertEqual(self.web.hits("POST", "/prompt")[0]["json"]["prompt"]["10"]["inputs"]["image"], "sub/up.png")

    def test_errors(self):
        self.setup_flow()
        self.web.on("GET", "/history/p1", {"p1": {"status": {"status_str": "error", "messages": [["execution_error", {"node_type": "KSampler", "exception_message": "out of memory"}]]}, "outputs": {}}})
        self.assertIn("KSampler out of memory", self.go(code=1))
        self.web.on("GET", "/history/p1", {})
        self.web.on("GET", "/queue", {"queue_running": [], "queue_pending": []})
        self.assertIn("多半是重启过", self.go(code=1))
        self.web.on("POST", "/prompt", (400, {}, {"error": {"type": "prompt_outputs_failed_validation", "message": "Prompt outputs failed validation"}, "node_errors": {"5": {"errors": [{"message": "Value not in list"}]}}}))
        self.assertIn("Value not in list", self.go(code=1))
        (self.d / "assets/t2i.json").write_text(json.dumps({"nodes": [], "links": []}), encoding="utf-8")
        self.assertIn("导出（API）", self.go(code=1))

    def test_not_running_or_not_set_up(self):
        self.setup_flow()
        self.web.close()
        self.assertIn("先把 ComfyUI 开起来", self.go(code=1))
        self.write({"a": {"out": "a.png", "prompt": "x"}})
        (self.d / "assets/gen.json").unlink()
        self.assertIn("没写 comfyui 的 workflow", self.go("--provider", "comfyui", code=3))


FAKE_CODEX = '''import json, re, shutil, sys, time
text = next(a for a in sys.argv if "Save it as" in a)
json.dump(sys.argv[1:], open("argv.json", "w", encoding="utf-8"))
print("thinking", __import__("os").environ.get("ARK_API_KEY"))
if "sleep" in text: time.sleep(30)
if "fail" in text: sys.exit(print("You've hit your usage limit."))
shutil.copy("src.png", re.search(r"Save it as (\\S+)", text)[1])
'''


class Command(Base):
    def setUp(self):
        super().setUp()
        self.file("src.png", png())
        (self.d / "codex.py").write_text(FAKE_CODEX, encoding="utf-8")
        fake = lambda exe: [sys.executable, str(self.d / "codex.py")] if exe == "codex" else None  # noqa: E731
        for m in (config, adapters):
            p = mock.patch.object(m, "locate", fake)
            p.start()
            self.addCleanup(p.stop)

    def argv(self):
        return json.loads((self.d / "argv.json").read_text(encoding="utf-8"))

    def codex_gen(self, args):
        with mock.patch.object(sys, "argv", ["tools/codex_gen.py", *args]):
            runpy.run_path(str(TOOLS / "codex_gen.py"), run_name="__main__")

    def test_old_codex_gen_command(self):
        """老入口：发给 Codex 的命令和提示词一字不差，日志还在 _codex/，--list、跳过、after 照旧；有别家的密钥也不换。"""
        self.write({"_style": "Ink style.", "bg": {"out": "assets/bg/a.png", "prompt": "A city", "size": "Wide 16:9, 1920x1080."},
                    "ch": {"out": "assets/ch.png", "edit": "Edit it.", "ref": ["assets/bg/a.png", "src.png"], "after": "bg"}})
        self.assertEqual(self.go("--list", main=self.codex_gen), "     bg\n     ch\n")
        out = self.go("bg", key="ARK_API_KEY", main=self.codex_gen)
        self.assertRegex(out, r"(?m)^ok   bg +\d+s  assets/bg/a\.png")
        head = ["exec", "--skip-git-repo-check", "--sandbox", "workspace-write"]
        text = "Generate an image: A city Ink style. Wide 16:9, 1920x1080. Save it as assets/bg/a.png"
        self.assertEqual(self.argv(), [*head, text])
        self.assertEqual((self.d / "assets/_codex/bg.txt").read_text(encoding="utf-8"), text)
        self.assertIn("thinking ***", (self.d / "assets/_codex/bg.log").read_text(encoding="utf-8"))
        self.go("--file", "assets/prompts.json", "--jobs", "2", main=self.codex_gen)
        self.assertEqual(self.argv(), [*head, "Edit it. Save it as assets/ch.png", "-i", "assets/bg/a.png", "-i", "src.png"])
        self.assertEqual(self.go("--list", main=self.codex_gen), "have bg\nhave ch\n")
        self.assertEqual(self.web.seen, [])

    def test_auto_picks_codex_and_reports(self):
        self.write({"a": {"out": "a.png", "prompt": "fail"}, "b": {"out": "b.png", "prompt": "ok"}})
        out = self.go("b")
        self.assertIn("没有哪家的密钥，但本机装了 Codex", out)
        self.assertIn("a（没额度）", self.go(code=1))

    def test_timeout_kills_it(self):
        self.write({"a": {"out": "a.png", "prompt": "sleep"}}, {"codex": {"timeout": 1}})
        t = time.time()
        self.assertIn("a（超时）", self.go(code=1))
        self.assertLess(time.time() - t, 15)

    def test_tmpdir_and_transparent(self):
        """自己定文件名的命令：写进 {tmpdir}，挑里面的图；背景是绿的就抠。"""
        self.file("src.png", png(bg=(0, 255, 0)))
        code = "import shutil,sys;shutil.copy('src.png', sys.argv[2]+'/out_001.png');open('said.txt','w',encoding='utf-8').write(sys.stdin.buffer.read().decode())"
        with mock.patch.object(config, "locate", lambda e: [e]), mock.patch.object(adapters, "locate", lambda e: [e]):
            self.write({"a": {"out": "a.png", "prompt": "图", "transparent": True}}, {"mine": {"type": "command", "argv": [sys.executable, "-c", code, "x", "{tmpdir}"], "stdin": "{text}"}}, default="mine")
            self.go()
        self.assertIn("#00ff00", (self.d / "said.txt").read_text(encoding="utf-8"))
        self.assertEqual(self.look("a.png").getpixel((2, 2))[3], 0)


class Locate(Base):
    @unittest.skipUnless(os.name == "nt", "只有 Windows 的 npm 命令是 .cmd 壳")
    def test_npm_shell_is_not_used(self):
        """npm 装的命令：直接找壳里面的 .js、.exe，不经过 cmd.exe（提示词里的 & 和引号会被当成命令）。"""
        b = self.d / "npm"
        for name, inner in (("codex", r"node_modules\@openai\codex\bin\codex.js"), ("tool", r"node_modules\tool\tool.exe")):
            self.file(f"npm/{inner}", b"")
            (b / f"{name}.cmd").write_text(f'@ECHO off\n"%_prog%"  "%dp0%\\{inner}" %*\n', encoding="utf-8")
        self.file("npm/node.exe", b"")
        (b / "odd.cmd").write_text("echo %*\n", encoding="utf-8")
        with mock.patch.dict(os.environ, {"PATH": str(b)}):
            self.assertEqual([Path(x).name.lower() for x in config.locate("codex")], ["node.exe", "codex.js"])
            self.assertEqual([Path(x).name for x in config.locate("tool")], ["tool.exe"])
            self.assertIsNone(config.locate("odd"))
        self.assertIsNone(config.locate("codex"))


class AgentDraws(Base):
    def test_hand_over_then_check(self):
        """什么都没有：不报错，写出清单；画好再跑就验收，坏的、比例不对的说清楚。"""
        self.write({"_style": "Ink.", "b": {"out": "assets/b.png", "edit": "Edit the attached.", "ref": "assets/a.png"}, "a": {"out": "assets/a.png", "prompt": "A cat", "size": "1920x1080", "transparent": True},
                    "c": {"out": "assets/c.png", "prompt": "x", "size": "1:1"}, "d": {"out": "assets/d.png", "prompt": "x"}})
        self.go("d", code=3)                                                  # 先只要一张：后面再要别的，这一张也还记着要验收
        out = self.go("a", "b", "c", code=3)
        for s in ("没有能出这一项的厂商密钥，也没有 Codex", "用自带的生图工具", "存到：assets/a.png", "## 3. c", "1920×1080（16:9）", "A cat Ink.", "alpha channel", "参考图：assets/a.png（前面那张出好才有）", "--file assets/prompts.json", "ARK_API_KEY"):
            self.assertIn(s, out)
        self.assertLess(out.index("## 1. a"), out.index("b（改图）"))
        self.assertIn("## 1. a", (self.d / "assets/_gen/待生成.md").read_text(encoding="utf-8"))
        self.file("assets/a.png", png(bg=(0, 255, 0)))                       # 画在绿底上
        self.file("assets/b.png", b"not an image")
        self.file("assets/c.png", png())                                      # 要 1:1，给了 16:9
        out = self.go(code=1)
        self.assertRegex(out, r"(?m)^ok   a .*验过了")
        self.assertIn("b（出来的东西不对）", out)
        self.assertIn("c（出来的东西不对）比例不对：要 1440×1440，出来是 192×108", out)
        self.assertIn("## 1. d", out)
        self.assertIn('"d"', (self.d / "assets/_gen/agent.json").read_text(encoding="utf-8"))
        a = self.look("assets/a.png")
        self.assertEqual((a.mode, a.getpixel((2, 2))[3], a.getpixel((96, 54))[3]), ("RGBA", 0, 255))
        self.assertTrue((self.d / "assets/_gen/raw/a.png").exists(), "抠底前的原图要留着")
        self.assertTrue((self.d / "assets/c.png").exists(), "不合格的也不能删人家的图")
        for n, im in (("b", png()), ("c", png(100, 100)), ("d", png())):
            self.file(f"assets/{n}.png", im)
        self.assertIn("都齐了", self.go())
        self.assertIn("都有了", self.go())

    def test_picked_provider_without_key(self):
        """点名的那家没有密钥：不换成别家收费的，直接让 Agent 出；再跑的命令里带着原来的 --provider。"""
        self.write({"a": {"out": "a.png", "prompt": "x"}})
        out = self.go("--provider", "ark", code=3, key="OPENAI_API_KEY")
        self.assertIn("没有环境变量 ARK_API_KEY，所以改成 Agent 自己出", out)
        self.assertIn("--provider ark", out)

    def test_paid_one_waits_for_agent_one(self):
        self.write({"a": {"out": "a.png", "prompt": "x", "provider": "agent"}, "b": {"out": "b.png", "edit": "y", "ref": "a.png"}}, self.local("ark"))
        self.web.on("POST", "/images/generations", {"data": [{"b64_json": base64.b64encode(png()).decode()}]})
        self.assertIn("另外 1 项要等上面的出好：b", self.go(code=3, key="ARK_API_KEY"))
        self.assertEqual(self.web.seen, [])
        self.file("a.png", png())
        self.go()
        self.assertTrue((self.d / "b.png").exists())

    def test_as_a_real_command(self):
        """真的开一个进程跑：输出是 UTF-8，退出码 3。"""
        self.write({"图": {"out": "a.png", "prompt": "x"}})
        for tool in ("gen.py", "codex_gen.py"):
            r = subprocess.run([sys.executable, str(TOOLS / tool)], cwd=self.d, capture_output=True, timeout=60, env={k: v for k, v in os.environ.items() if k != "PYTHONUTF8"})
            self.assertEqual(r.returncode, 3, r.stderr.decode("utf-8", "replace"))
            self.assertIn("待生成清单", r.stdout.decode("utf-8"))
            self.assertIn(f"tools/{tool}' '图' --file assets/prompts.json", r.stdout.decode("utf-8"))


class Transparent(Base):
    def setUp(self):
        super().setUp()
        self.write({"a": {"out": "a.png", "prompt": "a fox", "transparent": True}}, self.local("minimax"))
        os.environ["MINIMAX_API_KEY"] = SECRET
        self.web.on("POST", "/images/generations", {"data": [{"url": f"{self.web.url}/r"}]})
        self.web.on("GET", "/r", png(bg=(0, 255, 0), fmt="JPEG"))

    def test_green_screen(self):
        self.go()
        self.assertIn("pure green (#00ff00)", self.web.hits("POST", "/images/generations")[0]["json"]["prompt"])
        im = self.look("a.png")
        self.assertEqual((im.mode, im.getpixel((2, 2))[3], im.getpixel((96, 54))[3]), ("RGBA", 0, 255))
        self.assertGreater(im.getpixel((96, 54))[0], im.getpixel((96, 54))[2] + 100, "红蓝通道反了")

    def test_other_screen_color(self):
        self.write({"a": {"out": "a.png", "prompt": "a frog", "transparent": "#ff00ff"}}, self.local("ark"))
        self.web.on("GET", "/r", png(bg=(255, 0, 255)))
        self.go("--provider", "ark", key="ARK_API_KEY")
        j = self.web.hits("POST", "/images/generations")[0]["json"]
        self.assertIn("pure magenta (#ff00ff)", j["prompt"])
        self.assertNotIn("background", j)

    def test_no_key_module(self):
        """引擎里没有抠底工具：知道要抠的，花钱之前就说；出来才发现要抠的，原图留着，有了工具接着抠，不重新出。"""
        with mock.patch.object(image, "KEY", self.d / "没有.py"):
            self.assertIn("没有 tools/assets/key.py", self.go(code=1))
            self.assertEqual(self.web.seen, [])
            self.write({"a": {"out": "a.png", "prompt": "a fox", "transparent": True}}, self.local("qwen"))
            os.environ["BAILIAN_WORKSPACE_ID"] = "ws"
            out = self.go("--provider", "qwen", code=1, key="DASHSCOPE_API_KEY")
            self.assertIn("更新引擎后再跑一遍，会直接抠，不重新出图", out)
        self.assertFalse((self.d / "a.png").exists())
        n = len(self.web.seen)
        self.go()
        self.assertEqual(len(self.web.seen), n, "又出了一遍")
        self.assertEqual(self.look("a.png").mode, "RGBA")

    def test_dirty_screen(self):
        """底色不纯：说抠不了，下次重出。"""
        self.web.on("GET", "/r", png(bg=(200, 200, 200)))
        self.assertIn("抠不了底", self.go(code=1))
        self.web.on("GET", "/r", png(bg=(0, 255, 0)))
        self.go()
        self.assertEqual(len(self.web.hits("POST", "/images/generations")), 2)


class Spec(Base):
    def test_out_stays_inside(self):
        """out 不许跑出项目，不许写成脚本；一项写错不影响别的。"""
        bad = {"up": "../x.png", "abs": str(self.d.parent / "y.png"), "deep": "assets/../../z.png", "script": "tools/gen.py", "none": ""}
        self.write({**{n: {"out": o, "prompt": "x"} for n, o in bad.items()}, "ok": {"out": "ok.png", "prompt": "x"}, "same": {"out": "assets/../ok.png", "prompt": "x"}, "empty": {"out": "e.png"},
                    "jpg": {"out": "j.jpg", "prompt": "x", "transparent": True}, "text": "x"}, self.local("ark"))
        self.web.on("POST", "/images/generations", {"data": [{"b64_json": base64.b64encode(png()).decode()}]})
        out = self.go(code=1, key="ARK_API_KEY")
        self.assertEqual(len(self.web.seen), 1)
        for s in ("up（这边的问题）out 不在项目目录里", "abs（这边的问题）out 不在项目目录里", "deep（这边的问题）out 不在项目目录里", "script（这边的问题）out 的后缀", "none（这边的问题）没写 out", "same（这边的问题）和 ok 存到同一个文件",
                  "empty（这边的问题）没写 prompt", "jpg（这边的问题）要透明底", "text（这边的问题）这一项要写成"):
            self.assertIn(s, out)
        self.assertFalse(list(self.d.parent.glob("[xyz].png")))

    def test_order(self):
        """参考图是别的项要出的，不写 after 也排在后面；前一张没成，后一张不试；绕圈的说出来。"""
        self.write({"c": {"out": "c.png", "edit": "y", "ref": "b.png"}, "b": {"out": "b.png", "edit": "fail", "ref": "a.png"}, "a": {"out": "a.png", "prompt": "x"},
                    "p": {"out": "p.png", "prompt": "x", "after": "q"}, "q": {"out": "q.png", "prompt": "x", "after": "p"}, "z": {"out": "z.png", "prompt": "x", "after": "nobody"}}, self.local("ark"))
        self.web.on("POST", "/images/generations", lambda r: (400, {}, {"message": "bad size"}) if "fail" in r["json"]["prompt"] else {"data": [{"b64_json": base64.b64encode(png()).decode()}]})
        out = self.go(code=1, key="ARK_API_KEY")
        self.assertEqual([r["json"]["prompt"] for r in self.web.seen], ["x", "fail"])
        for s in ("b（参数不对）", "c（这边的问题）要等的 b 没出来", "after 绕成了一圈", "nobody 不在这份清单里"):
            self.assertIn(s, out)
        self.assertIn("把 b 也写进", self.go("c", code=1))

    def test_who_draws(self):
        """--provider > 这一项的 > default > 自动。不收参考图的那家自动跳过，点名的就说清楚。"""
        self.file("r.png", png())
        self.write({"a": {"out": "a.png", "prompt": "x"}, "b": {"out": "b.png", "prompt": "x", "provider": "openai"}, "c": {"out": "c.png", "prompt": "x", "ref": "r.png"}}, default="zhipu")
        for k in ("ZAI_API_KEY", "OPENAI_API_KEY", "ARK_API_KEY"):
            os.environ[k] = SECRET
        out = self.go("--dry-run", code=1)
        for s in ("1 项用 zhipu（智谱 GLM-Image）：assets/gen.json 的 default", "1 项用 openai（OpenAI GPT Image）：这一项指定", "c（这边的问题）zhipu 不收参考图", "现在能用、也能出这一项的：ark、openai"):
            self.assertIn(s, out)
        self.assertIn("3 项用 ark（火山方舟 Seedream）：--provider 指定", self.go("--dry-run", "--provider", "ark"))
        (self.d / "assets/gen.json").unlink()
        del os.environ["ARK_API_KEY"], os.environ["OPENAI_API_KEY"]
        out = self.go("a", "c", "--dry-run", code=0)
        self.assertIn("1 项用 zhipu（智谱 GLM-Image）：环境变量里有 ZAI_API_KEY", out)
        self.assertIn("1 项用 agent", out)
        self.assertIn("没有叫 nobody 的厂商", self.go("a", "--provider", "nobody", code=1))

    def test_dry_run_touches_nothing(self):
        self.file("r.png", png())
        self.write({"a": {"out": "a.png", "prompt": "x", "ref": "r.png", "size": "1920x1080"}}, self.local("ark"))
        before = sorted(self.d.rglob("*"))
        out = self.go("--dry-run", key="ARK_API_KEY")
        self.assertEqual((sorted(self.d.rglob("*")), self.web.seen), (before, []))
        self.assertIn(f"POST {self.web.url}/images/generations", out)
        self.assertIn('"size": "1920x1080"', out)

    def test_config_mistakes(self):
        self.write({"a": {"out": "a.png", "prompt": "x"}})
        for cfg, say in (({"ark": {"api_key": "sk-abc"}}, "密钥放环境变量"), ({"ark": {"headers": {"Authorization": "Bearer sk-abc"}}}, "密钥放环境变量"), ({"ark": {"base_url": "http://api.example.com"}}, "明文"),
                         ({"x": {"type": "magic"}}, "之一"), ({"x": {"type": "openai_images"}}, "还要写 base_url、model"), ({"x": {"like": "nobody"}}, "自带的只有")):
            self.write({"a": {"out": "a.png", "prompt": "x"}}, cfg)
            self.assertIn(say, self.go(code="说明"))
        self.write({"a": {"out": "a.png", "prompt": "x"}}, {"lite": {"like": "ark", "model": "m2", "base_url": self.web.url}})
        self.assertIn('"model": "m2"', self.go("--dry-run", "--provider", "lite", key="ARK_API_KEY"))
        self.write({"a": {"out": "a.png", "prompt": "x"}}, {"ark": {"base_url": "https://proxy.example.com/v3"}})
        self.assertIn("ARK_API_KEY 会发到那里", self.go("--dry-run"))

    def test_sizes(self):
        self.assertEqual([spec.parse_size(s) for s in ("Wide 16:9, 1920x1080.", "Square 1:1, 1024×1024.", "9:16", "", "Tall")], [(1920, 1080), (1024, 1024), (1080, 1920), (0, 0), (0, 0)])
        for name, p in PRESET.items():
            rule = p.get("size") or {}
            for w, h in ((1920, 1080), (1024, 1024), (1024, 1536), (3840, 2160), (640, 360), (1600, 1200)):
                a, b = spec.fit(w, h, rule)
                self.assertLess(abs(a / b / (w / h) - 1), 0.05, (name, w, h, a, b))
                if "choices" not in rule:
                    self.assertTrue(rule.get("min_pixels", 0) <= a * b <= rule.get("max_pixels", 1e12) and max(a, b) <= rule.get("max_side", 1e9) and not a % rule.get("multiple", 1) and not b % rule.get("multiple", 1), (name, a, b))
        with self.assertRaises(net.GenError):
            spec.fit(4000, 500, {"max_ratio": 3})

    def test_presets(self):
        """自带的预设：都载得进来，写了出处，没实测的标着没实测，里面没有密钥。"""
        every, _ = config.load(self.d)
        self.assertEqual(set(every), set(PRESET))
        text = (TOOLS / "gen_providers.json").read_text(encoding="utf-8")
        self.assertFalse(re.search(r"sk-\w{8}|Bearer \w", text))
        for name, p in PRESET.items():
            if p.get("key_env"):
                self.assertTrue(p["doc"].startswith("https://") and p["tested"] is False and str(p.get("base_url", "")).startswith("https://"), name)
        out = self.go("--providers", key="ARK_API_KEY")
        self.assertIn("能用    ark", out)
        self.assertIn("没有环境变量 DASHSCOPE_API_KEY、BAILIAN_WORKSPACE_ID", out)


if __name__ == "__main__":
    unittest.main()
