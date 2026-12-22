"""渲染锁：几个渲染共用一张显卡时排队，同一时间只让一个跑（一起跑会爆显存，Windows 重置显卡驱动，整个桌面卡死）。

  python tools/gpu_lock.py status                                 # 谁占着、占了多久、那个进程还在不在（空着退出码 0，有人占 1）
  python tools/gpu_lock.py run --who "走廊 4 组灯" -- blender -b …  # 拿到锁再跑这条命令，跑完放掉，退出码照传
  python tools/gpu_lock.py clear                                  # 清掉主人已经不在的锁；--force 连判断不了的也清（先确认真没人在用）

Python 里（tools/blender/render.py 渲整段时就是这样用的）：
  with gpu_lock.hold('镜头 hall'):     # 占不到就等；出了 with 就放掉，报错、Ctrl+C 也一样
      渲染()
整段渲染才占锁；看一两张静帧、几帧小样不用占。

约定（别的语言、shell 脚本照这个写，就能和它互相排队）：
  锁是一个目录。路径取环境变量 RENDER_LOCK；没设就是项目文件夹（在引擎里跑就是引擎仓库）上一级的 .render_lock，
  所以放在同一个文件夹下的几个项目共用一把。项目分散在几处、又是同一张显卡时，给它们设同一个 RENDER_LOCK。
  拿锁 = 建这个目录（mkdir；已经有了就是别人占着，等一会儿再试）。放锁 = 删掉里面的 owner.txt，再删目录。
  owner.txt 一行文字：谁 | 什么时候（ISO，带时区） | pid=进程号。可以有几个 pid=（命令和它启动的渲染进程）。
  主人不在 = 写了 pid，而且这些进程全没了（进程号被后来的别的进程用了，也算没了）。
  没写 pid 的、还没有 owner.txt 的，一律当有人在用，只等不抢。
  清别人留下的锁：先建 <锁目录>.break（也是 mkdir，同一时间只让一个人清），在里面重读一遍 owner.txt，还是没人才删。
  子进程不用再排队：拿着锁的进程把 RENDER_LOCK_PID 设成自己的进程号，子进程看到锁里写着这个 pid 就直接用，不等也不删，
  只把自己的 pid 添在这一行后面（上级被杀了、子进程还在渲，锁就仍然算有人用）。
"""
import argparse
import contextlib
import datetime
import errno
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

ENV_PATH, ENV_PID = "RENDER_LOCK", "RENDER_LOCK_PID"
REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
POLL = 5.0            # 占不到时每隔几秒再试
BREAK_TIMEOUT = 60.0  # 清锁只要几毫秒；.break 放了这么久，是清的人死在半路了


def lock_path(root=None):
    """锁目录：环境变量 RENDER_LOCK > 项目文件夹的上一级。root 是项目根目录；没给就从当前目录往上找（在项目的 app/ 里跑也认得），
    找不到用引擎仓库。"""
    env = os.environ.get(ENV_PATH, "").strip()
    if env:
        return os.path.abspath(env)
    if not root:
        here = Path.cwd()
        root = next((d for d in (here, *here.parents) if (d / "data" / "audio.json").exists() or (d / "app" / "package.json").exists()), REPO)
    return os.path.join(os.path.dirname(os.path.abspath(root)), ".render_lock")


# ---------------------------------------------------------------- 进程还在不在

def _started_windows(pid):
    import ctypes
    from ctypes import wintypes
    k = ctypes.WinDLL("kernel32", use_last_error=True)
    k.OpenProcess.argtypes, k.OpenProcess.restype = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD), wintypes.HANDLE
    k.CloseHandle.argtypes = (wintypes.HANDLE,)
    k.GetExitCodeProcess.argtypes = (wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD))
    k.GetProcessTimes.argtypes = (wintypes.HANDLE, *[ctypes.POINTER(wintypes.FILETIME)] * 4)
    h = k.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
    if not h:
        return None if ctypes.get_last_error() == 87 else 0.0  # 87：没有这个进程；别的错（没权限）说明它在
    try:
        code = wintypes.DWORD()
        if k.GetExitCodeProcess(h, ctypes.byref(code)) and code.value != 259:  # 259：还在跑
            return None
        t = [wintypes.FILETIME() for _ in range(4)]
        if not k.GetProcessTimes(h, *[ctypes.byref(x) for x in t]):
            return 0.0
        return ((t[0].dwHighDateTime << 32) + t[0].dwLowDateTime) / 1e7 - 11644473600.0  # 1601 年起的 100 ns → 1970 年起的秒
    finally:
        k.CloseHandle(h)


def started(pid):
    """进程的启动时间（1970 年起的秒）；进程不在是 None；在、但问不到时间是 0。"""
    if pid <= 0:
        return None
    if sys.platform == "win32":
        return _started_windows(pid)
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return None
    except PermissionError:
        pass  # 别的用户的进程：在
    return 0.0


# ---------------------------------------------------------------- 锁里写的是谁

class Owner:
    """owner.txt 的一行。pids 空 = 没写进程号，判断不了。written：这行是什么时候写的（文件时间）。"""

    def __init__(self, text, written):
        self.text = text
        self.pids = [int(p) for p in re.findall(r"\bpid=(\d+)", text)]
        self.since = self.written = written
        m = re.search(r"\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?", text)
        with contextlib.suppress(ValueError):  # 别的脚本写的时间认不出来：占了多久就按文件时间算
            self.since = datetime.datetime.fromisoformat(m.group()).timestamp() if m else written

    def state(self):
        """'alive' 主人还在；'gone' 写了进程号、全没了；'unknown' 没写进程号。"""
        if not self.pids:
            return "unknown"
        for pid in self.pids:
            t = started(pid)
            if t is not None and t <= self.written + 5:  # 比这行字还晚启动的，是别的进程用了同一个号（留 5 秒给时钟误差）
                return "alive"
        return "gone"

    def __str__(self):
        mins = max(0.0, time.time() - self.since) / 60
        note = {"alive": "进程还在", "gone": "进程已经不在", "unknown": "没写进程号，判断不了还在不在用"}[self.state()]
        return f"{self.text or '（没有 owner.txt）'}（{mins:.0f} 分钟，{note}）"


def _retry(f, *args):
    """改、删锁里的文件。Windows 上别人正读着它、或刚删还没删干净时会报没权限、目录不空，退让一下再试；两秒还不行就照原样报出来。"""
    for k in range(40):
        try:
            return f(*args)
        except OSError as e:
            if k == 39 or not (isinstance(e, PermissionError) or e.errno == errno.ENOTEMPTY):
                raise
        time.sleep(0.05)


def read_owner(path):
    """锁目录的主人；没有锁返回 None。"""
    try:
        st = os.stat(path)
    except FileNotFoundError:
        return None
    try:
        with open(os.path.join(path, "owner.txt"), encoding="utf-8", errors="replace") as fh:
            return Owner(" ".join(fh.read().split()), os.fstat(fh.fileno()).st_mtime)
    except (FileNotFoundError, NotADirectoryError):
        return Owner("", st.st_mtime) if os.path.exists(path) else None
    except PermissionError:
        return Owner("", st.st_mtime)  # 正在被改写，这一眼看不到内容：当有人在用


def _write_owner(path, text):
    f = os.path.join(path, "owner.txt")
    with open(f + ".tmp", "w", encoding="utf-8", newline="\n") as fh:
        fh.write(text + "\n")
    _retry(os.replace, f + ".tmp", f)


def _add_pid(path, pid):
    own = read_owner(path)
    if own and own.text and pid not in own.pids:
        _write_owner(path, f"{own.text} pid={pid}")


def _remove(path):
    """删掉锁目录（只认 owner.txt 这一个文件；里面有别的东西就不动，报错）。"""
    for name in ("owner.txt", "owner.txt.tmp"):
        with contextlib.suppress(FileNotFoundError):
            _retry(os.remove, os.path.join(path, name))
    try:
        _retry(os.rmdir, path)
    except FileNotFoundError:
        pass
    except OSError as e:
        raise RuntimeError(f"锁目录 {path} 删不掉，请手动处理。里面还有：{os.listdir(path)}（{e}）") from e


def _clear(path, allow=("gone",)):
    """清掉主人状态在 allow 里的锁：先占 .break，再重读一遍确认。返回清掉了没有。"""
    guard = path + ".break"
    try:
        os.mkdir(guard)
    except (FileExistsError, PermissionError):
        with contextlib.suppress(OSError):
            if time.time() - os.stat(guard).st_mtime > BREAK_TIMEOUT:
                os.rmdir(guard)
        return False
    try:
        now = read_owner(path)
        if now is None or now.state() not in allow:
            return False
        _remove(path)
        return True
    finally:
        with contextlib.suppress(FileNotFoundError):
            _retry(os.rmdir, guard)


# ---------------------------------------------------------------- 拿锁、放锁

class Lock:
    """拿到的锁。borrowed：锁是上级进程拿着的，这里只是借用，release 不删。"""

    def __init__(self, path, text, borrowed=False):
        self.path, self.text, self.borrowed = path, text, borrowed

    def add_pid(self, pid):
        """把另一个进程也写成主人：这边死了、它还在渲的时候，锁不会被当成没人要。"""
        _add_pid(self.path, pid)

    def release(self):
        if self.borrowed or self.text is None:
            return
        os.environ.pop(ENV_PID, None)
        now, mine = read_owner(self.path), self.text
        self.text = None
        if now is None or not now.text.startswith(mine):  # （后面可能多了子进程的 pid）
            print(f"[渲染锁] 锁已经不是自己的了，没有动它：{now or self.path}", flush=True)
            return
        _remove(self.path)


def _try_make(path):
    """建锁目录：建成返回 True，已经有人占着返回 False。"""
    for _ in range(10):
        try:
            os.mkdir(path)
            return True
        except FileExistsError:
            return False
        except PermissionError:
            if os.path.isdir(path):
                return False
            time.sleep(0.05)  # Windows 上目录刚被删、还没删干净时是这个错，退让一下再试
    raise RuntimeError(f"建不了渲染锁 {path}（没有写权限？）；换个地方就设环境变量 {ENV_PATH}")


def acquire(who, path=None, wait=None, poll=POLL, log=print):
    """拿锁，占不到就等。wait：最多等多少秒（默认一直等），到时间还没拿到抛 TimeoutError。用完要 release，一般用 hold。"""
    path = path or lock_path()
    up = os.environ.get(ENV_PID, "")
    if up.isdigit():
        own = read_owner(path)
        if own and int(up) in own.pids:
            _add_pid(path, os.getpid())
            return Lock(path, own.text, borrowed=True)
    try:
        os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    except OSError as e:
        raise RuntimeError(f"渲染锁要放的文件夹不存在也建不了：{path}（{e}）；换个地方就设环境变量 {ENV_PATH}") from e
    t0, said, said_at = time.monotonic(), None, 0.0
    while not _try_make(path):
        own = read_owner(path)
        if own is None:
            continue
        if own.state() == "gone" and _clear(path):
            log(f"[渲染锁] 清掉主人已经不在的锁：{own.text}", flush=True)
            continue
        waited = time.monotonic() - t0
        if own.text != said or waited - said_at > 300:
            log(f"[渲染锁] 等着：{own}", flush=True)
            said, said_at = own.text, waited
        if wait is not None and waited >= wait:
            raise TimeoutError(f"等了 {waited:.0f} 秒还没拿到渲染锁 {path}：{own}")
        time.sleep(poll if wait is None else min(poll, max(0.01, wait - waited)))  # 目录锁没有通知，只能隔一会儿看一眼
    who = " ".join(str(who).replace("|", "/").split()) or "没写名字"
    text = f"{who} | {datetime.datetime.now().astimezone().isoformat(timespec='seconds')} | pid={os.getpid()}"
    try:
        _write_owner(path, text)
    except BaseException:
        _remove(path)
        raise
    os.environ[ENV_PID] = str(os.getpid())
    return Lock(path, text)


@contextlib.contextmanager
def hold(who, path=None, wait=None, poll=POLL, log=print):
    """with hold('说明'): 占着锁做事，出来就放。参数同 acquire。"""
    lock = acquire(who, path, wait, poll, log)
    try:
        yield lock
    finally:
        lock.release()


# ---------------------------------------------------------------- 命令行

def run(cmd, who, wait=None):
    """占着锁跑一条命令，返回它的退出码。"""
    with hold(who, wait=wait) as lock:
        p = subprocess.Popen([shutil.which(cmd[0]) or cmd[0], *cmd[1:]])  # （which：Windows 上 bun 这类命令其实是 bun.cmd）
        lock.add_pid(p.pid)
        try:
            return p.wait()
        except KeyboardInterrupt:
            p.terminate()  # 先让渲染停下来，再放锁
            p.wait()
            raise


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="do", required=True)
    sub.add_parser("status", help="谁占着、占了多久、还在不在")
    r = sub.add_parser("run", help="占着锁跑一条命令")
    r.add_argument("--who", help="写进 owner.txt 的说明（默认是命令本身）")
    r.add_argument("--wait", type=float, help="最多等几分钟（默认一直等），等不到退出码 75")
    r.add_argument("cmd", nargs=argparse.REMAINDER, help="-- 后面写命令")
    c = sub.add_parser("clear", help="清掉主人已经不在的锁")
    c.add_argument("--force", action="store_true", help="没写进程号、判断不了的也清（先确认真没人在用）；进程还在的不清")
    a = ap.parse_args(argv)
    path = lock_path()
    own = read_owner(path)
    if a.do == "status":
        print(f"{path}\n{own if own else '空着'}")
        return 1 if own else 0
    if a.do == "clear":
        if own is None:
            print("空着，不用清")
            return 0
        if _clear(path, ("gone", "unknown") if a.force else ("gone",)):
            print(f"清掉了：{own.text or path}")
            return 0
        print(f"没有清：{own}" + ("" if own.state() != "unknown" else "。确认没人在用就加 --force"))
        return 1
    cmd = a.cmd[1:] if a.cmd[:1] == ["--"] else a.cmd
    if not cmd:
        ap.error("run 后面要写命令：python tools/gpu_lock.py run --who 说明 -- 命令…")
    try:
        return run(cmd, a.who or " ".join(cmd)[:80], a.wait * 60 if a.wait is not None else None)
    except TimeoutError as e:
        print(e, file=sys.stderr)
        return 75
    except RuntimeError as e:
        print(e, file=sys.stderr)
        return 1
    except FileNotFoundError as e:
        print(f"找不到命令 {cmd[0]}：{e}", file=sys.stderr)
        return 127


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    sys.exit(main())
