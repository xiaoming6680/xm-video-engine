"""逐帧导出：画面由你自己的 Python 函数给，这里管分块并行、断了接着渲、编码、拼接和配音。绕开 app、用 numpy / OpenCV / moderngl 逐帧画的片子用。

  python tools/export_frames.py film/picture.py:frame --to 82 -o out/film.mp4                       # 0–82 秒，60 帧
  python tools/export_frames.py film.picture:Film --to 82 --jobs 2 --lock --song audio/song.wav --start 15.6 -o out/film.mp4
  python tools/export_frames.py film/picture.py:frame --to 82 --redo 12:14.5,40:41 -o out/film.mp4   # 这两段重渲，其余用存着的
  python tools/export_frames.py film/picture.py:frame --still 3.2,18,40 -o out/look.jpg              # 几个时刻拼一张看，不出片

目标写成 模块:名字 或 文件.py:名字（在项目根目录跑）。名字是下面两种之一：
  函数  frame(t) → (h, w, 3) uint8 RGB。t 是秒，第 n 帧的 t = n / 帧率。只能取决于 t：块是分开在几个进程里渲的，不能指望上一帧刚画过
  类    class Film: setup(self) 可写可不写（建显卡上下文、读素材，每个进程只做一次）；frame(self, t) 同上；close(self) 可写可不写
  给的是 BGR（cv2 的顺序）就加 --bgr。--set 名字=值 传给函数或类的构造（值按 JSON 认，认不出当文字），例如 --set samples=8

块：时间按 --chunk 秒切开，每块一个无声 mp4 存在 out/chunks/<目标>/<参数>/，几个进程领着渲。中断了重跑同一条命令，渲好的块直接用。
什么时候算过期、自动重渲：参数变了（帧率、画质、缩放、--set……），或者渲这一块时用到的任何一个 .py 改了内容（不看修改时间，标准库和装的包不算）。
  代码以外的东西（图、json、着色器文件）看不出来，用 --also "assets/film/*.png" 告诉它，它们变了也重渲；懒得写就用 --redo。
进程数：纯处理器画的可以多开；用显卡的一般 2–3 个，并加 --lock 和别的渲染排队（规则见 gpu_lock.py）。有进程中途没了（多半是显卡驱动重置）会少开一个接着渲。
声音：--song 给原曲就配上，--start 是画面函数的第 0 秒对应歌的第几秒，真峰值自动压到 −1 dBTP（见 master_audio.py）；不给就是无声片。
"""
import argparse
import functools
import glob
import hashlib
import importlib
import importlib.util
import inspect
import json
import os
import re
import sys
import sysconfig
import time
from concurrent.futures import ProcessPoolExecutor, as_completed
from concurrent.futures.process import BrokenProcessPool
from contextlib import nullcontext
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE / "qa")]
import encode  # noqa: E402
import ffmpeg_path  # noqa: E402
import gpu_lock  # noqa: E402
import frames  # noqa: E402
from frames import MediaError, cli, ffmpeg, label, sheet, video  # noqa: E402

FORMAT = 1                       # 块的存法变了就加一，旧块作废
_live: dict = {}                 # 这个进程里已经装好的画面函数
OURS = [os.path.normcase(os.path.realpath(f)) for f in (__file__, encode.__file__, ffmpeg_path.__file__, gpu_lock.__file__, frames.__file__)]


# ---------------------------------------------------------------- 画面函数
def make_room() -> None:
    """项目里常有自己的 film/、frames.py，和引擎的工具重名：项目根目录排到最前，引擎的工具从 import 的路上让开（这里已经拿到手的照常用）。"""
    mine = {os.path.normcase(str(p)) for p in (HERE, HERE / "qa")}
    sys.path[:] = [str(Path.cwd()), *(p for p in sys.path if os.path.normcase(os.path.abspath(p)) not in mine)]
    for name in ("encode", "gpu_lock", "frames"):
        sys.modules.pop(name, None)


def load(target: str, args: dict):
    """目标 → (画一帧的函数, 收尾的函数)。"""
    where, _, name = target.rpartition(":")
    if not where or not name:
        raise MediaError(f"目标要写成 模块:名字 或 文件.py:名字，不是 {target!r}")
    make_room()
    try:
        if where.endswith(".py"):
            path = Path(where).resolve()
            if not path.is_file():
                raise MediaError(f"没有这个文件：{where}")
            sys.path.insert(0, str(path.parent))           # 它旁边的 .py 可以直接 import
            mod = importlib.import_module(path.stem)
            if Path(mod.__file__).resolve() != path:
                raise MediaError(f"{path.stem} 和已有的模块重名（{mod.__file__}）：给文件换个名字，或者写成 包.模块:{name}")
        else:
            mod = importlib.import_module(where)
    except ModuleNotFoundError as e:
        if e.name and where.startswith(e.name):
            raise MediaError(f"找不到模块 {where}：在项目根目录跑，或者写成 文件.py:{name}") from None
        raise
    got = getattr(mod, name, None)
    if not callable(got):
        raise MediaError(f"{where} 里没有能调用的 {name}")
    if not inspect.isclass(got):
        return functools.partial(got, **args) if args else got, lambda: None
    film = got(**args)
    if hasattr(film, "setup"):
        film.setup()
    draw = getattr(film, "frame", None) or (film if callable(film) else None)
    if not draw:
        raise MediaError(f"{name} 要有 frame(self, t)")
    return draw, getattr(film, "close", lambda: None)


def picture(draw, t: float, size=None) -> np.ndarray:
    """画一帧并检查格式。"""
    im = np.asarray(draw(t))
    if im.dtype != np.uint8 or im.ndim != 3 or im.shape[2] != 3 or size and im.shape != size:
        want = f"{size}，和前面的帧一样大" if size else "(高, 宽, 3)"
        raise MediaError(f"{t:.4f} 秒这一帧是 {im.dtype} {im.shape}，要的是 uint8 {want}")
    return im


# ---------------------------------------------------------------- 指纹
def digest(path) -> str:
    try:
        return hashlib.sha1(Path(path).read_bytes()).hexdigest()[:16]
    except OSError:
        return ""                # 没了、读不了：和存着的对不上，就算变了


def used_sources() -> dict[str, str]:
    """这个进程到现在为止用到的 .py（标准库、装的包、这里的工具不算）→ 内容指纹。"""
    skip = [os.path.normcase(os.path.realpath(p)) + os.sep for p in {sysconfig.get_path("stdlib"), sysconfig.get_path("platstdlib")} if p]
    out = {}
    for m in list(sys.modules.values()):
        f = getattr(m, "__file__", None)
        if not f or not f.endswith(".py"):
            continue
        real = os.path.normcase(os.path.realpath(f))
        if real in OURS or any(real.startswith(s) for s in skip) or "site-packages" in real or "dist-packages" in real:
            continue
        out[os.path.realpath(f)] = digest(f)
    return out


def watched(patterns: list[str]) -> dict[str, str]:
    """--also 点名的文件 → 内容指纹。多了、少了文件也算变。"""
    out = {}
    for p in patterns:
        hit = [f for f in glob.glob(p, recursive=True) if os.path.isfile(f)]
        if not hit:
            raise MediaError(f"--also {p} 一个文件也没对上")
        out.update({Path(f).as_posix(): digest(f) for f in hit})
    return dict(sorted(out.items()))


# ---------------------------------------------------------------- 一块
def render(job: dict) -> tuple[str, int, float]:
    """在工作进程里渲一块：写 mp4，再写旁边的 .json（用到的源码），两个都在才算渲好。返回 (块名, 帧数, 用了几秒)。"""
    key = (job["target"], json.dumps(job["args"], sort_keys=True))
    t0 = time.perf_counter()
    if key not in _live:
        _live[key] = load(job["target"], job["args"])
    draw, fps, out = _live[key][0], job["fps"], Path(job["out"])
    first = picture(draw, job["first"] / fps)
    h, w = first.shape[:2]
    scale = tuple(round(v * job["scale"] / 2) * 2 for v in (w, h)) if job["scale"] != 1 else None
    with encode.writer(out, (w, h), fps, crf=job["crf"], preset=job["preset"], pix="bgr24" if job["bgr"] else "rgb24", scale=scale) as put:
        put(first)
        for n in range(job["first"] + 1, job["last"]):
            put(picture(draw, n / fps, first.shape))
    note = out.with_suffix(".json.tmp")
    note.write_text(json.dumps({"sources": used_sources(), "also": job["also"]}, ensure_ascii=False, indent=1), encoding="utf-8")
    os.replace(note, out.with_suffix(".json"))
    return out.stem, job["last"] - job["first"], time.perf_counter() - t0


def stale(job: dict, now: dict) -> str:
    """这一块为什么要渲；空的就是还能用。now：这次已经算过的源码指纹。"""
    out = Path(job["out"])
    try:
        note = json.loads(out.with_suffix(".json").read_text(encoding="utf-8"))
        if not out.is_file():
            return "还没渲"
        for f, was in note["sources"].items():
            if f not in now:
                now[f] = digest(f)
            if now[f] != was:
                return f"{Path(f).name} 改过"
        return "" if note["also"] == job["also"] else "--also 的文件变了"
    except (OSError, ValueError, KeyError):
        return "还没渲"


def drop(job: dict) -> None:
    out = Path(job["out"])
    for f in (out.with_suffix(".json"), out):                 # 先删 .json：断在中间也不会把旧块当成好的
        f.unlink(missing_ok=True)


# ---------------------------------------------------------------- 整片
def seconds(text: str) -> list[tuple[float, float]]:
    """'12:14.5,40:41' → [(12.0, 14.5), (40.0, 41.0)]"""
    try:
        out = [tuple(float(x) for x in part.split(":")) for part in text.split(",") if part.strip()]
        if any(len(p) != 2 or p[1] <= p[0] for p in out):
            raise ValueError
        return out
    except ValueError:
        raise MediaError(f"--redo 要写 起:止（秒），逗号隔开，不是 {text!r}") from None


def plan(a, args: dict, also: dict) -> list[dict]:
    """切块。块边对齐到从第 0 帧数起的整格，只渲其中一段时，中间的块和渲整片时是同一批。"""
    f0, f1 = round(a.from_ * a.fps), round(a.to * a.fps)
    if f1 <= f0:
        raise MediaError(f"--to（{a.to:g}）要大于 --from（{a.from_:g}）")
    step = max(1, round(a.chunk * a.fps))
    keep = {"format": FORMAT, "target": a.target, "args": args, "fps": a.fps, "scale": a.scale, "crf": a.crf, "preset": a.preset, "bgr": a.bgr}
    mark = hashlib.sha1(json.dumps(keep, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:8]
    d = (Path("out/chunks") / re.sub(r"[^\w.-]+", "_", a.target) / mark).resolve()
    cuts = [f0, *range((f0 // step + 1) * step, f1, step), f1]
    return [{**keep, "also": also, "first": p, "last": q, "out": str(d / f"{p:06d}_{q:06d}.mp4")} for p, q in zip(cuts, cuts[1:])]


def run(todo: list[dict], jobs: int, log=print) -> None:
    """几个进程领着渲。有进程中途没了就少开一个，把没渲完的接着渲。"""
    total, done, t0 = sum(j["last"] - j["first"] for j in todo), 0, time.perf_counter()
    while todo:
        ex = ProcessPoolExecutor(min(jobs, len(todo)))
        wait = {ex.submit(render, j): j for j in todo}
        try:
            for f in as_completed(wait):
                name, n, _ = f.result()
                todo.remove(wait[f])
                done += n
                rate = done / (time.perf_counter() - t0)
                log(f"{name} 好了，{done}/{total} 帧，{rate:.1f} 帧每秒，大约还要 {(total - done) / rate:.0f} 秒", flush=True)
        except BrokenProcessPool:
            if jobs <= 1:
                raise MediaError("渲染进程中途没了（显卡驱动重置、内存不够，或者代码里直接退出了）。修好后重跑同一条命令，渲好的块还在") from None
            jobs -= 1
            log(f"有个渲染进程中途没了，剩下 {len(todo)} 块改用 {jobs} 个进程接着渲", flush=True)
        finally:
            ex.shutdown(cancel_futures=True)


def join(jobs: list[dict], out: Path) -> None:
    """拼起来，画面不重新编码；帧数对不上就报错。"""
    out.parent.mkdir(parents=True, exist_ok=True)
    d = Path(jobs[0]["out"]).parent
    ls, tmp = d / f"list.{os.getpid()}.txt", out.with_name(f".{out.stem}.{os.getpid()}.tmp{out.suffix}")
    ls.write_text("".join(f"file '{Path(j['out']).name}'\n" for j in jobs), encoding="utf-8")
    try:
        ffmpeg("-y", "-f", "concat", "-safe", "0", "-i", ls, "-map", "0:v:0", "-c", "copy", "-movflags", "+faststart", tmp)
        want, got = jobs[-1]["last"] - jobs[0]["first"], video(tmp).count
        if got != want:
            raise MediaError(f"拼出来是 {got} 帧，应该是 {want} 帧：加 --redo {jobs[0]['first'] / jobs[0]['fps']:g}:{jobs[-1]['last'] / jobs[0]['fps']:g} 全部重渲一遍再试")
        os.replace(tmp, out)
    finally:
        ls.unlink(missing_ok=True)
        tmp.unlink(missing_ok=True)


def stills(a, args: dict) -> None:
    from PIL import Image
    draw, close = load(a.target, args)
    ts, tiles = [float(x) for x in a.still.split(",")], []
    for t in ts:
        t = round(t * a.fps) / a.fps
        im = Image.fromarray(picture(draw, t)[..., ::-1 if a.bgr else 1])
        w = im.width if len(ts) == 1 else min(im.width, 960)
        tiles.append(label(im.resize((w, round(im.height * w / im.width)), Image.Resampling.LANCZOS), f"{t:.3f}s"))
    close()
    a.out.parent.mkdir(parents=True, exist_ok=True)
    sheet(tiles, 1 if len(ts) == 1 else 2 if len(ts) <= 4 else 3).save(a.out, **({"quality": 92} if a.out.suffix.lower() in (".jpg", ".jpeg") else {}))
    print(a.out.as_posix())


def value(text: str):
    name, eq, v = text.partition("=")
    if not eq or not name.isidentifier():
        raise argparse.ArgumentTypeError(f"要写 名字=值，不是 {text!r}")
    try:
        return name, json.loads(v)
    except ValueError:
        return name, v


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("target", help="模块:名字 或 文件.py:名字")
    ap.add_argument("-o", "--out", type=Path, required=True, help="成片；--still 时是图")
    ap.add_argument("--from", dest="from_", type=float, default=0.0, help="从第几秒")
    ap.add_argument("--to", type=float, help="到第几秒")
    ap.add_argument("--fps", type=float, default=60, help="帧率，默认 60")
    ap.add_argument("--jobs", type=int, default=min(4, os.cpu_count() or 1), help="几个进程，默认 4")
    ap.add_argument("--chunk", type=float, default=2.0, help="一块几秒，默认 2")
    ap.add_argument("--redo", default="", help="这几段重渲：起:止（秒），逗号隔开")
    ap.add_argument("--also", action="append", default=[], help="画面还用到哪些文件（可以写通配符，可重复）：它们变了也重渲")
    ap.add_argument("--set", dest="args", action="append", type=value, default=[], metavar="名字=值", help="传给函数或类的参数，可重复")
    ap.add_argument("--bgr", action="store_true", help="画面函数给的是 BGR")
    ap.add_argument("--scale", type=float, default=1.0, help="成片缩到几倍（预览用，如 0.5）；画面函数照样画原尺寸")
    ap.add_argument("--crf", type=float, default=16, help="画质，越小越好，默认 16")
    ap.add_argument("--preset", default="medium", help="x264 的 preset")
    ap.add_argument("--lock", action="store_true", help="占着渲染锁渲（用显卡画的时候加）")
    ap.add_argument("--song", help="原曲：渲完配上")
    ap.add_argument("--start", type=float, default=0.0, help="画面函数的第 0 秒是歌的第几秒")
    ap.add_argument("--fade-out", type=float, default=0.0, help="声音最后几秒淡出")
    ap.add_argument("--still", help="只出这几个时刻的图（秒，逗号隔开）")
    a = ap.parse_args()
    args = dict(a.args)
    if a.still:
        return stills(a, args)
    if a.to is None:
        ap.error("要写 --to：到第几秒为止")
    jobs, t0 = plan(a, args, watched(a.also)), time.perf_counter()
    for lo, hi in seconds(a.redo):
        for j in jobs:
            if j["first"] < hi * a.fps and j["last"] > lo * a.fps:
                drop(j)
    now: dict = {}
    why = {j["out"]: stale(j, now) for j in jobs}
    todo = [j for j in jobs if why[j["out"]]]
    reasons = sorted({w for w in why.values() if w})
    print(f"共 {len(jobs)} 块，要渲 {len(todo)} 块{'（' + '、'.join(reasons) + '）' if reasons else ''}，存在 {Path(jobs[0]['out']).parent}", flush=True)
    for j in todo:
        drop(j)
    if todo:
        with gpu_lock.hold(f"逐帧导出 {a.target}") if a.lock else nullcontext():
            run(todo, max(1, a.jobs))
    join(jobs, a.out)
    if a.song:
        import master_audio
        master_audio.replace_audio(a.out, a.song, a.out, start=a.start + jobs[0]["first"] / a.fps, fade_out=a.fade_out)
    n = jobs[-1]["last"] - jobs[0]["first"]
    print(f"{a.out.as_posix()}：{n} 帧，{n / a.fps:.3f} 秒{'' if a.song else '，无声'}；用了 {time.perf_counter() - t0:.0f} 秒")


if __name__ == "__main__":
    cli(main)
