"""版本和审片（tools/film.py、tools/filmkit/）的测试：在临时项目里真跑命令、真开服务，片子用 ffmpeg 现做。页面上的操作在 app/tests/review.e2e.ts。

  python -m unittest tools/test_film.py
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from http.client import HTTPConnection
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
sys.path.insert(0, str(TOOLS))
from ffmpeg_path import FFMPEG  # noqa: E402

FILM = [sys.executable, str(TOOLS / "film.py")]
ENV = {**os.environ, "PYTHONUTF8": "1"}


class Project(unittest.TestCase):
    def setUp(self):
        self.d = Path(tempfile.mkdtemp(prefix="片!"))
        self.addCleanup(shutil.rmtree, self.d, True)

    def film(self, *args, code=0) -> str:
        r = subprocess.run([*FILM, *args], cwd=self.d, capture_output=True, text=True, encoding="utf-8", env=ENV, timeout=120)
        self.assertEqual(r.returncode, code, r.stdout + r.stderr)
        return r.stdout + r.stderr

    def clip(self, name, dur=6.0, moved=(), gop=30, h=180, extra=()):
        """深色底上一个白方块；moved 是 [(起, 止), …]：这几段里方块挪了地方。"""
        w, on = h * 16 // 9, "+".join(f"between(t,{a},{b})" for a, b in moved) or "0"
        box = lambda x, when: f"drawbox=x={x}:y={h // 3}:w={h // 5}:h={h // 5}:color=white:t=fill:enable='{when}'"  # noqa: E731
        # 关键帧隔固定的帧数，同样的参数：没动的那几组编出来逐字节一样，和引擎分段导出的情形相同
        subprocess.run([FFMPEG, "-v", "error", "-y", "-f", "lavfi", "-i", f"color=c=0x202830:s={w}x{h}:r=30:d={dur},{box(w // 4, f'not({on})')},{box(w * 3 // 4, on)}",
                        "-c:v", "libx264", "-crf", "20", "-g", str(gop), "-keyint_min", str(gop), "-sc_threshold", "0", "-x264-params", "scenecut=0:rc-lookahead=0:mbtree=0", "-pix_fmt", "yuv420p", *extra, str(self.d / name)], check=True)
        return name

    def state(self) -> dict:
        return json.loads((self.d / "film/film.json").read_text(encoding="utf-8"))

    def put(self, **kw):
        s = {**self.state(), **kw}
        (self.d / "film/film.json").write_text(json.dumps(s, ensure_ascii=False), encoding="utf-8")


class Collect(Project):
    def test_changed_parts_are_found(self):
        self.film("init", "--range", "0,12", "--every", "3")
        self.film("add", self.clip("a.mp4", 12))
        out = self.film("add", self.clip("b.mp4", 12, moved=[(4, 4.6), (9, 10)]))
        (a, b), (c, d) = self.state()["versions"][1]["changed"]
        for got, want in ((a, 4), (b, 4.6), (c, 9), (d, 10)):
            self.assertAlmostEqual(got, want, delta=0.5)
        self.assertIn("2 处画面不一样", out)
        self.assertIn("画面都一样", self.film("add", self.clip("c.mp4", 12, moved=[(4, 4.6), (9, 10)])))

    def test_offsets_are_aligned_before_comparing(self):
        self.film("init", "--range", "0,6", "--every", "3")
        self.film("add", self.clip("a.mp4", 6, moved=[(3, 4)]), "--offset", "0")
        self.film("add", self.clip("b.mp4", 5, moved=[(2, 3)]), "--offset", "1")          # 同样的画面，只是从歌的第 1 秒开始
        self.assertEqual(self.state()["versions"][1]["changed"], [])

    def test_ready_films_are_not_transcoded(self):
        self.film("init", "--range", "0,6", "--every", "3")
        self.film("add", self.clip("a.mp4"))
        self.assertNotIn("另转了一份", self.film("add", self.clip("b.mp4", gop=30)))
        self.assertIn("另转了一份", self.film("add", self.clip("sparse.mp4", gop=300)))       # 关键帧太稀，拖着不跟手
        self.assertEqual([v["same"] for v in self.state()["versions"]], [True, True, False])

    def test_edits_made_while_collecting_survive(self):
        """收一版要几秒，这中间人在页面上点的不能被盖掉。"""
        self.film("init", "--range", "0,20", "--every", "5")
        self.film("add", self.clip("a.mp4", 20))
        self.clip("b.mp4", 20, gop=600, h=1080)                                            # 要转码，慢
        p = subprocess.Popen([*FILM, "add", "b.mp4"], cwd=self.d, env=ENV, stdout=subprocess.DEVNULL)
        n = 0
        while p.poll() is None and n < 4:
            self.film("lock", f"s0{n + 1}", "v1")
            n += 1
        self.assertGreater(n, 0)
        self.assertEqual(p.wait(60), 0)
        s = self.state()
        self.assertEqual([v["id"] for v in s["versions"]], ["v1", "v2"])
        self.assertEqual(sum(bool(x.get("locked")) for x in s["picks"].values()), n)

    def test_many_writers_at_once(self):
        self.film("init", "--range", "0,60", "--every", "5")
        ps = [subprocess.Popen([*FILM, "say", f"s{i + 1:02d}", f"打算 {i}"], cwd=self.d, env=ENV, stdout=subprocess.DEVNULL) for i in range(12)]
        self.assertEqual([p.wait(60) for p in ps], [0] * 12)
        self.assertEqual(sum(bool(x.get("plan")) for x in self.state()["picks"].values()), 12)

    def test_old_moments_become_comments(self):
        self.film("init", "--range", "0,6", "--every", "3")
        self.put(picks={"s01": {"pick": "v1", "marks": [{"v": "v1", "t": 1.5, "text": "太暗"}]}}, comments=None or [])
        self.film("say", "s02", "x")
        s = self.state()
        self.assertEqual([(c["t"], c["text"], c["state"]) for c in s["comments"]], [(1.5, "太暗", "open")])
        self.assertNotIn("marks", s["picks"]["s01"])


class Page(Project):
    def setUp(self):
        super().setUp()
        self.film("init", "--range", "0,12", "--every", "3")
        self.film("add", self.clip("a.mp4", 12), "--note", "第一版")

    def open(self) -> int:
        out = self.film("review", "--no-wait", "--port", "5310")
        port = int(out.split("http://127.0.0.1:")[1].split()[0])
        pid = json.loads((self.d / "film/.cache/page.json").read_text(encoding="utf-8"))["pid"]
        self.addCleanup(self.stop, pid)
        return port

    @staticmethod
    def stop(pid):
        subprocess.run(["taskkill", "/F", "/PID", str(pid)] if os.name == "nt" else ["kill", str(pid)], capture_output=True)
        time.sleep(0.2)                                                                       # Windows 上进程没了，文件要过一会儿才放开

    def ask(self, port, path, body=None, **headers):
        c = HTTPConnection("127.0.0.1", port, timeout=30)
        c.request("GET" if body is None else "POST", path, None if body is None else json.dumps(body), headers)
        r = c.getresponse()
        return r.status, r.read(), r.headers

    def test_only_this_computer_only_known_files(self):
        port = self.open()
        self.assertEqual(self.film("review", "--no-wait", "--port", "5310").count(f":{port}"), 1)          # 开着的接着用，不另开
        code, body, _ = self.ask(port, "/")
        self.assertEqual((code, b"app.js" in body), (200, True))
        self.assertEqual(self.ask(port, "/api/state", Host="evil.example")[0], 403)
        self.assertEqual(self.ask(port, "/api/save", {"overall": "x"})[0], 403)                            # 没带自定义的头：别的网站发来的
        for bad in ("/../film.py", "/%2e%2e/film.py", "/film.py", "/m?v=../../film", "/src?v=v9", "/__pycache__"):
            self.assertEqual(self.ask(port, bad)[0], 404, bad)
        code, body, h = self.ask(port, "/m?v=v1", Range="bytes=100-199")
        self.assertEqual((code, len(body), h["Content-Range"].split("/")[0]), (206, 100, "bytes 100-199"))
        self.assertEqual(self.ask(port, "/m?v=v1", Range="bytes=999999999-")[0], 416)
        self.assertEqual(self.ask(port, "/strip?v=v1")[1][:2], b"\xff\xd8")

    def test_save_takes_only_what_people_may_change(self):
        port, ok = self.open(), {"X-Film": "1"}
        self.assertEqual(self.ask(port, "/api/save", {"picks": {"s01": {"pick": "v1", "plan": "改掉", "x": 1}, "s99": {"pick": "v1"}},
                                                      "comments": {"c1": {"t": 1, "v": "v1", "text": "字小", "round": 9}, "../x": {"t": 1, "v": "v1"}}, "versions": []}, **ok)[0], 200)
        s = self.state()
        self.assertEqual(s["picks"], {"s01": {"pick": "v1"}})
        self.assertEqual([(c["id"], c["text"], c.get("round")) for c in s["comments"]], [("c1", "字小", None)])
        self.assertEqual(len(s["versions"]), 1)
        self.ask(port, "/api/save", {"comments": {"c1": None}}, **ok)
        self.assertEqual(self.state()["comments"], [])
        self.assertEqual(self.ask(port, "/api/save", {"picks": 3}, **ok)[0], 400)

    def test_round_trip(self):
        """人提交，等着的 Agent 拿到意见；收了新版，意见转成等验收；没说话的段落不算认可。"""
        port, ok = self.open(), {"X-Film": "1"}
        p = subprocess.Popen([*FILM, "review", "a.mp4", "--port", "5310", "--wait", "1"], cwd=self.d, env=ENV, stdout=subprocess.PIPE, text=True, encoding="utf-8")
        for _ in range(100):
            if json.loads(self.ask(port, "/api/rev")[1])["waiting"]:
                break
            time.sleep(0.1)
        else:
            self.fail("页面不知道有 Agent 在等")
        self.ask(port, "/api/save", {"comments": {"c1": {"t": 1.5, "v": "v1", "text": "字太小", "tags": ["看不清"], "box": [0.1, 0.2, 0.3, 0.2]}, "c2": {"t": 4, "v": "v1", "tags": ["保留"], "text": ""}},
                                     "picks": {"s04": {"pick": "none"}}, "overall": "再亮一点"}, **ok)
        self.assertEqual(self.ask(port, "/api/submit", {"v": "v1", "approve_rest": True}, **ok)[0], 200)
        out, _ = p.communicate(timeout=30)
        self.assertEqual(p.returncode, 0)
        for want in ("整片：再亮一点", "c1  0:01.50", "看不清；字太小", "红框是对方指的地方", "特意说了要保留的", "整段重做：s04", "已认可，不要再动：s03", '--fix c1="怎么改的"'):
            self.assertIn(want, out)
        self.assertTrue((self.d / "film/notes/c1_1.50.jpg").exists())
        s = self.state()
        self.assertEqual([c["state"] for c in s["comments"]], ["open", "open"])
        self.assertEqual((s["picks"]["s03"], s["rounds"][0]["read"], s["overall"]), ({"pick": "v1", "locked": True}, True, ""))
        self.assertIn("第 1 轮意见", self.film("feedback"))
        # 新版：动到了认可过的 s03（6–9 秒）
        out = self.film("review", self.clip("b.mp4", 12, moved=[(1, 2), (7, 8)]), "--fix", "c1=字号加大一倍", "--no-wait", "--port", "5310")
        self.assertIn("s03（锁定 v1）：最大块差", out)
        self.assertIn("还有 1 条意见没说明怎么改的：c2", out)
        s = self.state()
        self.assertEqual([(c["state"], c["reply"], c["fixed"]) for c in s["comments"]], [("done", "字号加大一倍", "v2"), ("done", "", "v2")])
        self.assertEqual(s["versions"][1]["touched"], ["s03"])
        # 人没改认 s03 的新版，也没验收：都要告诉 Agent
        r = json.loads(self.ask(port, "/api/submit", {"v": "v2", "approve_rest": False}, **ok)[1])
        self.assertIn("s03（恢复成 v1）", r["text"])
        self.assertIn("对方还没验收，不算通过：c1、c2", r["text"])

    def test_nobody_submits(self):
        self.open()
        self.assertIn("还没有提交", self.film("review", "a.mp4", "--port", "5310", "--wait", "0.03", code=3))

    def test_plans_before_any_picture(self):
        self.put(versions=[], picks={"s01": {"plan": "黑场起"}, "s02": {"plan": "快切", "plan_fix": "别太快", "plan_ok": "no"}}, targets=[{"id": "t01", "file": "", "source": "", "note": "冷夜", "verdict": "yes", "user_note": "再暗些"}])
        port = self.open()
        text = json.loads(self.ask(port, "/api/submit", {"v": "", "approve_rest": True}, **{"X-Film": "1"})[1])["text"]
        for want in ("s01：同意", "s02：不同意，别太快", "采用 t01（冷夜）：再暗些"):
            self.assertIn(want, text)


if __name__ == "__main__":
    unittest.main()
