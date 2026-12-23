"""tools/gpu_lock.py 的测试：真的起几个进程来抢同一把锁（锁放在临时文件夹，不碰真正的渲染锁）。

  python -m unittest tools/test_gpu_lock.py
"""
import contextlib
import io
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import gpu_lock as G  # noqa: E402

TOOL = str(Path(G.__file__).resolve())
QUIET = lambda *a, **k: None  # noqa: E731


def child(code, env, **kw):
    """另起一个 Python：能 import gpu_lock。"""
    head = f"import sys, os, time; sys.path.insert(0, {str(Path(TOOL).parent)!r}); import gpu_lock as G\n"
    return subprocess.Popen([sys.executable, "-c", head + code], env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf-8", **kw)


def dead_pid():
    """一个刚结束的进程的进程号。"""
    p = subprocess.Popen([sys.executable, "-c", ""])
    p.wait()
    return p.pid


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="锁!")  # 路径带中文和 !
        self.lock = os.path.join(self.tmp.name, ".render_lock")
        self.env = {**os.environ, G.ENV_PATH: self.lock, "PYTHONUTF8": "1"}
        self.env.pop(G.ENV_PID, None)
        p = mock.patch.dict(os.environ, self.env, clear=True)
        p.start()
        self.addCleanup(self.tmp.cleanup)
        self.addCleanup(p.stop)

    def put(self, text=None):
        os.mkdir(self.lock)
        if text is not None:
            Path(self.lock, "owner.txt").write_text(text, encoding="utf-8")


class Hold(Base):
    def test_writes_one_line_and_cleans_up(self):
        with G.hold("镜头 a | b\n第二行"):
            line = Path(self.lock, "owner.txt").read_text(encoding="utf-8")
            self.assertRegex(line, rf"^镜头 a / b 第二行 \| \d{{4}}-\d\d-\d\dT[\d:]+[+-]\d\d:\d\d \| pid={os.getpid()}\n$")
            self.assertEqual(os.environ[G.ENV_PID], str(os.getpid()))
        self.assertFalse(os.path.exists(self.lock))
        self.assertNotIn(G.ENV_PID, os.environ)

    def test_released_on_error(self):
        with self.assertRaises(ZeroDivisionError), G.hold("x"):
            1 / 0
        self.assertFalse(os.path.exists(self.lock))

    def test_nested_in_the_same_process(self):
        with G.hold("外"):
            with G.hold("里", wait=0.1):
                pass
            self.assertTrue(os.path.exists(self.lock))  # 里层出来，外层还占着

    def test_default_path_is_next_to_the_project(self):
        del os.environ[G.ENV_PATH]
        self.assertEqual(G.lock_paths("C:/x/片子")[1:], [G.lock_path("C:/x/片子")])
        self.assertEqual(G.lock_path("C:/x/片子" if os.name == "nt" else "/x/片子"), os.path.join(os.path.abspath("C:/x" if os.name == "nt" else "/x"), ".render_lock"))
        self.assertEqual(G.lock_path(), os.path.join(os.path.dirname(G.REPO), ".render_lock"))
        app = Path(self.tmp.name, "片子", "app")  # 在项目的 app/ 里跑，也是项目的上一级
        app.mkdir(parents=True)
        (app / "package.json").write_text("{}")
        self.addCleanup(os.chdir, os.getcwd())
        os.chdir(app)
        self.assertEqual(os.path.realpath(G.lock_path()), os.path.realpath(os.path.join(self.tmp.name, ".render_lock")))

    def test_release_leaves_someone_elses_lock(self):
        lock = G.acquire("我")
        G._remove(self.lock)
        self.put("别人 | 2026-01-01T00:00:00+08:00 | pid=1")
        with contextlib.redirect_stdout(io.StringIO()) as out:
            lock.release()
        self.assertIn("不是自己的", out.getvalue())
        self.assertTrue(os.path.exists(os.path.join(self.lock, "owner.txt")))

    def test_unwritable_parent_is_explained(self):
        blocker = os.path.join(self.tmp.name, "文件")
        Path(blocker).write_text("x")
        with self.assertRaisesRegex(RuntimeError, G.ENV_PATH):
            G.acquire("x", path=os.path.join(blocker, "sub", "lock"))


class TwoPlaces(Base):
    """没设 RENDER_LOCK 时占两处：主目录下全机共用的，和项目上一级、旧脚本认的。"""

    def setUp(self):
        super().setUp()
        del os.environ[G.ENV_PATH]
        self.home = Path(self.tmp.name, "家")
        self.home.mkdir()
        os.environ.update(HOME=str(self.home), USERPROFILE=str(self.home))
        self.sites = [Path(self.tmp.name, n) for n in ("甲处", "乙处")]
        for s in self.sites:
            (s / "片/data").mkdir(parents=True)
            (s / "片/data/audio.json").write_text("{}")
        self.addCleanup(os.chdir, os.getcwd())
        os.chdir(self.sites[0] / "片")
        self.all, self.near = self.home / ".render_lock", self.sites[0] / ".render_lock"

    def grab(self, **kw):
        return G.hold("我", wait=0.15, poll=0.02, log=QUIET, **kw)

    def test_both_are_taken_and_released(self):
        with self.grab():
            for p in (self.all, self.near):
                self.assertIn(f"pid={os.getpid()}", (p / "owner.txt").read_text(encoding="utf-8"))
        self.assertFalse(self.all.exists() or self.near.exists())

    def test_projects_in_different_places_queue(self):
        p = child("with G.hold('别处的'):\n    print('in', flush=True); sys.stdin.readline()", dict(os.environ), cwd=self.sites[1] / "片")
        try:
            self.assertEqual(p.stdout.readline().strip(), "in")
            with self.assertRaisesRegex(TimeoutError, "别处的"), self.grab():
                pass
            self.assertFalse(self.near.exists())
        finally:
            p.communicate("\n")
        with self.grab():
            pass

    def test_old_scripts_queue_both_ways(self):
        """旧脚本只认项目上一级那处、不写 pid：它占着时我们等，而且不占着全机那处干等；我们占着时它也建不成。"""
        self.near.mkdir()
        (self.near / "owner.txt").write_text("旧脚本 | 今天", encoding="utf-8")
        with self.assertRaisesRegex(TimeoutError, "旧脚本"), self.grab():
            pass
        self.assertFalse(self.all.exists())
        os.chdir(self.sites[1] / "片")                                     # 别处的项目不受它影响
        with self.grab():
            pass
        os.chdir(self.sites[0] / "片")
        G._remove(self.near)
        with self.grab(), self.assertRaises(FileExistsError):
            self.near.mkdir()

    def test_backs_out_when_beaten_to_the_second(self):
        """占到全机那处、去占第二处时被旧脚本抢先：把第一处放掉再等。"""
        real = G._try_make

        def make(path):
            if os.path.samefile(os.path.dirname(path), self.sites[0]):
                self.near.mkdir()                                         # 旧脚本这时候占了它
            return real(path)

        with mock.patch.object(G, "_try_make", make):
            self.assertEqual(G._take(G.lock_paths(), "我 | x | pid=1"), str(self.near))
        self.assertFalse(self.all.exists())

    def test_borrows_what_the_parent_holds(self):
        """上级是只占一处的旧版（锁里写着它的 pid）：那一处借用，另一处自己占；出来只放自己的。"""
        self.near.mkdir()
        (self.near / "owner.txt").write_text(f"旧版上级 | 2026-12-01T10:00:00+08:00 | pid={os.getppid()}", encoding="utf-8")
        os.environ[G.ENV_PID] = str(os.getppid())
        with self.grab() as lock:
            self.assertEqual((lock.owned, lock.borrowed), ([str(self.all)], [str(self.near)]))
            self.assertIn(f"pid={os.getpid()}", (self.near / "owner.txt").read_text(encoding="utf-8"))
            with self.grab() as inner:
                self.assertEqual(inner.owned, [])
        self.assertEqual(os.environ[G.ENV_PID], str(os.getppid()))
        self.assertFalse(self.all.exists())
        self.assertTrue(self.near.exists())

    def test_same_place_only_once(self):
        project = self.home / "片"
        self.assertEqual(G.lock_paths(str(project)), [str(self.all)])

    def test_status_and_clear_cover_both(self):
        self.near.mkdir()
        (self.near / "owner.txt").write_text(f"死了的 | 2026-12-01T10:00:00+08:00 | pid={dead_pid()}", encoding="utf-8")
        with contextlib.redirect_stdout(io.StringIO()) as out:
            self.assertEqual(G.main(["status"]), 1)
            self.assertEqual(G.main(["clear"]), 0)
            self.assertEqual(G.main(["status"]), 0)
        self.assertIn(str(self.all), out.getvalue())
        self.assertIn("清掉了：死了的", out.getvalue())


class Busy(Base):
    def test_live_owner_is_never_robbed(self):
        p = child("with G.hold('别人'):\n    print('in', flush=True); sys.stdin.readline()\nprint('out', flush=True)", self.env)
        try:
            self.assertEqual(p.stdout.readline().strip(), "in")
            with self.assertRaisesRegex(TimeoutError, "别人.*进程还在"):
                G.acquire("我", wait=0.4, poll=0.05, log=QUIET)
            self.assertEqual(G.main(["clear"]), 1)
            self.assertEqual(G.main(["clear", "--force"]), 1)  # 进程还在：--force 也不清
            self.assertTrue(os.path.exists(self.lock))
            p.stdin.write("\n")
            p.stdin.flush()
            with G.hold("我", wait=30, poll=0.05, log=QUIET):  # 他放了就轮到我
                self.assertEqual(p.stdout.readline().strip(), "out")
        finally:
            p.communicate("\n")

    def test_dead_owner_is_replaced(self):
        self.put(f"死了的 | 2026-12-01T10:00:00+08:00 | pid={dead_pid()}")
        said = []
        with G.hold("我", wait=5, log=lambda s, **k: said.append(s)):
            self.assertIn(f"pid={os.getpid()}", Path(self.lock, "owner.txt").read_text(encoding="utf-8"))
        self.assertTrue(any("清掉主人已经不在的锁" in s for s in said), said)
        self.assertFalse(os.path.exists(self.lock + ".break"))

    def test_one_of_several_pids_alive_counts_as_alive(self):
        self.put(f"命令和子进程 | 2026-12-01T10:00:00+08:00 | pid={dead_pid()} pid={os.getpid()}")
        self.assertEqual(G.read_owner(self.lock).state(), "alive")

    def test_no_pid_or_no_owner_is_left_alone(self):
        for text in (None, "", "shell 脚本 | Tue Dec 22 10:05:00 2026"):
            self.put(text)
            with self.assertRaisesRegex(TimeoutError, "判断不了"):
                G.acquire("我", wait=0.1, poll=0.02, log=QUIET)
            self.assertEqual(G.main(["clear"]), 1)
            self.assertEqual(G.main(["clear", "--force"]), 0)
            self.assertFalse(os.path.exists(self.lock))

    @unittest.skipUnless(sys.platform == "win32", "只有 Windows 上问得到进程的启动时间")
    def test_reused_pid_is_not_the_owner(self):
        self.put(f"很久以前 | 2020-01-01T00:00:00+08:00 | pid={os.getpid()}")
        f = os.path.join(self.lock, "owner.txt")
        self.assertEqual(G.read_owner(self.lock).state(), "alive")
        os.utime(f, (1577808000, 1577808000))  # 这行字写于 2020 年，本进程今天才启动
        self.assertEqual(G.read_owner(self.lock).state(), "gone")

    def test_abandoned_breaker_does_not_block_forever(self):
        self.put(f"死了的 | 2026-12-01T10:00:00+08:00 | pid={dead_pid()}")
        os.mkdir(self.lock + ".break")
        with self.assertRaises(TimeoutError):
            G.acquire("我", wait=0.1, poll=0.02, log=QUIET)  # 别人正在清：等
        os.utime(self.lock + ".break", (time.time() - 120,) * 2)
        with G.hold("我", wait=5, poll=0.02, log=QUIET):
            pass


class Many(Base):
    def test_only_one_at_a_time(self):
        """八个进程同时抢，中间不断有人占着锁直接消失：任何时候里面只有一个，死人的锁都有人清，最后什么也不留。"""
        inside = os.path.join(self.tmp.name, "inside")
        dies = f"import sys, os; sys.path.insert(0, {str(Path(TOOL).parent)!r}); import gpu_lock as G; G.acquire('消失', wait=60, poll=0.003, log=lambda *a, **k: None); os._exit(0)"
        code = f"""
import subprocess
sys.stdin.readline()
for k in range(6):
    if (os.getpid() // 4 + k) % 3 == 0:
        subprocess.run([sys.executable, '-c', {dies!r}], check=True)
    with G.hold(f'w {{k}}', wait=60, poll=0.003, log=lambda *a, **k: None):
        os.mkdir({inside!r}); time.sleep(0.005); os.rmdir({inside!r})
print('ok')
"""
        ps = [child(code, self.env) for _ in range(8)]
        for p in ps:
            p.stdin.write("\n")
            p.stdin.flush()
        out = [p.communicate(timeout=120)[0].strip() for p in ps]
        self.assertEqual(out, ["ok"] * 8)
        self.assertEqual(os.listdir(self.tmp.name), [])


class Cli(Base):
    def cli(self, *args):
        return subprocess.run([sys.executable, TOOL, *args], env=self.env, capture_output=True, text=True, encoding="utf-8", timeout=60)

    def test_run_passes_the_exit_code_and_the_lock_to_the_child(self):
        inner = f"import sys; sys.path.insert(0, {str(Path(TOOL).parent)!r}); import gpu_lock as G\nwith G.hold('里', wait=1):\n    print(G.read_owner(G.lock_path()).text)\nsys.exit(7)"
        r = self.cli("run", "--who", "外 面", "--", sys.executable, "-c", inner)
        self.assertEqual(r.returncode, 7, r.stderr)
        self.assertRegex(r.stdout, r"^外 面 \| \S+ \| pid=\d+ pid=\d+")
        self.assertFalse(os.path.exists(self.lock))

    def test_status(self):
        self.assertEqual(self.cli("status").returncode, 0)
        with G.hold("镜头"):
            r = self.cli("status")
        self.assertEqual(r.returncode, 1)
        self.assertIn("进程还在", r.stdout)

    def test_errors_are_readable(self):
        self.assertEqual(self.cli("run").returncode, 2)
        self.assertEqual(self.cli("run", "--", "没有这个命令").returncode, 127)
        with G.hold("占着"):
            r = self.cli("run", "--wait", "0.001", "--", sys.executable, "-c", "print('不该跑')")
        self.assertEqual(r.returncode, 75)
        self.assertNotIn("不该跑", r.stdout)

    @unittest.skipUnless(sys.platform == "win32", "只有 Windows 有 .cmd")
    def test_runs_cmd_shims(self):
        Path(self.tmp.name, "hi.cmd").write_text("@echo hi %1\n@exit /b 5\n")
        self.env["PATH"] = self.tmp.name + os.pathsep + self.env["PATH"]
        r = self.cli("run", "--", "hi", "there")
        self.assertEqual((r.returncode, r.stdout.strip()), (5, "hi there"))

    def test_killed_wrapper_with_a_live_child_still_counts(self):
        p = subprocess.Popen([sys.executable, TOOL, "run", "--who", "外", "--", sys.executable, "-c", "import sys; print('up', flush=True); sys.stdin.readline()"],
                             env=self.env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf-8")
        self.assertEqual(p.stdout.readline().strip(), "up")
        for _ in range(100):  # 等包装进程把子进程的 pid 添进去
            if len(G.read_owner(self.lock).pids) == 2:
                break
            time.sleep(0.05)
        p.kill()
        p.wait()
        own = G.read_owner(self.lock)
        self.assertEqual(own.state(), "alive")
        p.stdin.close()  # 子进程读到结尾，自己退出
        for _ in range(200):
            if own.state() == "gone":
                break
            time.sleep(0.05)
        self.assertEqual(own.state(), "gone")
        p.stdout.close()


if __name__ == "__main__":
    unittest.main()
