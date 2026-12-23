"""找外部程序（ffmpeg、ffprobe、bun），编 AAC 的参数（AAC），和用 ffprobe 读文件信息。只用标准库，哪个 Python 都能导入。

  from ffmpeg_path import FFMPEG, FFPROBE, MediaError, cli, ffmpeg, probe, stream, rate, duration, find_bun
  duration("歌.flac")                              # 秒
  v = stream(probe("片.mp4"), "video")             # 画面那一路的信息（dict），没有就是 None；rate(v["r_frame_rate"]) 是帧率
  ffmpeg("-y", "-i", "a.mp4", "-c", "copy", "b.mkv")   # 跑一次 ffmpeg，返回 stdout；出错、超时抛 MediaError（一句能直接给人看的话）

ffmpeg 的找法：环境变量 FFMPEG → PATH → winget 装的 → 各盘根目录下解压的 ffmpeg*/bin。ffprobe 看 FFPROBE，再看 ffmpeg 旁边，再照样找。
解码画面不要直接调 ffmpeg：颜色和帧号容易错，用 tools/qa/frames.py。
"""
import json
import os
import shutil
import string
import subprocess
import sys
from pathlib import Path


class MediaError(RuntimeError):
    """文件读不了、ffmpeg 出错或超时。文字直接给人看。"""


def cli(main) -> None:
    """脚本的入口：输出一律 UTF-8（Windows 的管道默认 GBK）；MediaError 变成一句话加退出码 1，不甩一屏堆栈。"""
    for s in (sys.stdout, sys.stderr):
        s.reconfigure(encoding="utf-8", errors="replace")
    try:
        main()
    except MediaError as e:
        sys.exit(str(e))


def install_dirs():
    """ffmpeg 不在 PATH 上时常见的位置：winget 的包、各盘根目录下解压的 ffmpeg*/bin（Windows）。"""
    winget = Path.home() / "AppData/Local/Microsoft/WinGet/Packages"
    if winget.is_dir():
        yield from winget.glob("Gyan.FFmpeg*/**/bin")
    if os.name == "nt":
        for c in string.ascii_uppercase:
            if Path(f"{c}:/").is_dir():
                yield from Path(f"{c}:/").glob("ffmpeg*/bin")


def _find(name: str) -> str:
    exe = f"{name}.exe" if os.name == "nt" else name
    given = os.environ.get(name.upper())
    if given:
        hit = shutil.which(given)
        if not hit:
            raise FileNotFoundError(f"环境变量 {name.upper()} 写的 {given} 不存在")
        return hit
    beside = Path(os.environ["FFMPEG"]).with_name(exe) if os.environ.get("FFMPEG") else None   # FFMPEG 指了一份，ffprobe 用同一份
    hit = str(beside) if beside and beside.exists() else shutil.which(name)
    hit = hit or next((str(d / exe) for d in install_dirs() if (d / exe).exists()), None)
    if not hit:
        raise FileNotFoundError(f"找不到 {name}：装 ffmpeg 并加到 PATH，或把环境变量 {name.upper()} 设成它的完整路径")
    return hit


FFMPEG = _find("ffmpeg")
FFPROBE = _find("ffprobe")

# 编 AAC 用这几个参数。关掉强度立体声（aac_is：高频只存一路，两个声道都用它）和噪声替代（aac_pns：高频的噪声不存，放的时候现造）：
# 码率给到 320k 用不着它们省地方，开着的话响的歌编完真峰值会凭空涨 2–4 dB，关了只涨 0.7 dB 左右，和原声也更接近（两首歌实测信噪比高 8–11 dB）
AAC = ["-c:a", "aac", "-aac_coder", "fast", "-aac_is", "0", "-aac_pns", "0"]


def shared_dir() -> str | None:
    """ffmpeg 共享库版（带 avcodec-*.dll）的 bin 目录，torchcodec 要用：先看环境变量 FFMPEG_SHARED_DIR，再看 PATH 上和常见位置的 ffmpeg 旁边有没有 DLL。"""
    given = os.environ.get("FFMPEG_SHARED_DIR")
    near = [Path(p).parent for p in (shutil.which("ffmpeg"),) if p]
    return next((str(d) for d in ([Path(given)] if given else [*near, *install_dirs()]) if any(d.glob("avcodec-*.dll"))), None)


def bun_places():
    """bun 可能在的位置，先后就是优先顺序：PATH → 官方安装目录 → npm 全局目录。
    最后一处是给 Windows 的：在商店版的应用（比如桌面版的 Agent）里跑 npm i -g，东西其实写进了那个应用自己的 AppData
    （%LOCALAPPDATA%/Packages/<应用>/LocalCache/Roaming/npm），只有它自己能在 %APPDATA%/npm 看到；从 py 启动的 Python 看不到，要按真实位置找。"""
    env = os.environ.get
    yield from (shutil.which("bun"), shutil.which("bun.cmd"))
    for home in (env("BUN_INSTALL"), Path.home() / ".bun"):
        yield from (Path(home) / "bin" / n for n in ("bun.exe", "bun")) if home else ()
    for npm in (env("npm_config_prefix"), env("APPDATA") and Path(env("APPDATA")) / "npm"):
        yield from (Path(npm) / n for n in ("bun.cmd", "bin/bun")) if npm else ()
    if env("LOCALAPPDATA"):
        yield from sorted(Path(env("LOCALAPPDATA")).glob("Packages/*/LocalCache/Roaming/npm/bun.cmd"))


def find_bun() -> str:
    """bun 的完整路径。都没有就返回 "bun"，启动时会抛 FileNotFoundError。"""
    for c in filter(None, bun_places()):
        if Path(c).is_file():
            exe = Path(c).parent / "node_modules/bun/bin/bun.exe"      # npm 的 .cmd 只是个壳，经过它时参数里的 & 会被当成两条命令
            return str(exe if exe.exists() else c)
    return "bun"


def _run(cmd: list, timeout: float, **kw) -> subprocess.CompletedProcess:
    what = Path(cmd[0]).stem
    try:
        r = subprocess.run([str(c) for c in cmd], stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout, **kw)
    except subprocess.TimeoutExpired:
        raise MediaError(f"{what} 跑了 {timeout:g} 秒还没完，停掉了：{' '.join(map(str, cmd[1:]))[:300]}") from None
    if r.returncode:
        err = [x for x in r.stderr.decode("utf-8", "replace").splitlines() if x.strip()]
        raise MediaError(f"{what} 出错：{'；'.join(err[-3:])[:600] or f'退出码 {r.returncode}'}")
    return r


def ffmpeg(*args, timeout: float = 3600, stdin: bytes | None = None, cwd=None) -> bytes:
    """跑一次 ffmpeg，返回 stdout。"""
    feed = {"input": stdin} if stdin is not None else {"stdin": subprocess.DEVNULL}
    return _run([FFMPEG, "-hide_banner", "-v", "error", *args], timeout, cwd=cwd, **feed).stdout


# ---------------------------------------------------------------- ffprobe
def ffprobe(*args, timeout: float = 300) -> str:
    """跑一次 ffprobe，返回打印的字。"""
    return _run([FFPROBE, "-v", "error", *args], timeout).stdout.decode()


ENTRIES = ("stream=index,codec_type,codec_name,width,height,pix_fmt,r_frame_rate,avg_frame_rate,start_time,duration,nb_frames,"
           "color_range,color_space,color_transfer,color_primaries:stream_side_data=rotation:stream_disposition=attached_pic:"
           "format=format_name,start_time,duration")   # 不带 tags：里面常有整首歌词


def probe(path, entries: str = ENTRIES) -> dict:
    """文件信息：{"streams": [...], "format": {...}}。读不了抛 MediaError。"""
    if not Path(path).exists():
        raise MediaError(f"没有这个文件：{path}")
    try:
        return json.loads(_run([FFPROBE, "-v", "error", "-show_entries", entries, "-of", "json", path], 60).stdout)
    except MediaError as e:
        raise MediaError(f"读不了 {path}（{e}）") from None


def stream(info: dict, kind: str) -> dict | None:
    """第一路画面（"video"，不算封面图）或声音（"audio"）；没有返回 None。"""
    for s in info.get("streams", []):
        if s.get("codec_type") == kind and not (s.get("disposition") or {}).get("attached_pic"):
            return s
    return None


def packet_times(path) -> list[float]:
    """画面每一帧的显示时刻（秒，从小到大）。只读包头不解码；容器没写时间戳（AVI）时是空的。"""
    out = ffprobe("-select_streams", "v:0", "-show_entries", "packet=pts_time,flags", "-of", "csv=p=0", path)
    rows = [x.split(",") for x in out.split()]
    return sorted(float(t) for t, flag in (r[:2] for r in rows if len(r) > 1) if t != "N/A" and "D" not in flag)   # D：剪掉不显示的


def key_times(path) -> list[float]:
    """每个关键帧在第几秒（从小到大）。只读包头不解码。"""
    out = ffprobe("-select_streams", "v:0", "-show_entries", "packet=pts_time,flags", "-of", "csv=p=0", path)
    return sorted(float(r[0]) for x in out.split() if len(r := x.split(",")) > 1 and "K" in r[1] and r[0] != "N/A")


def rate(text: str | None) -> float:
    """"24000/1001" → 23.976；没写或 0/0 是 0.0。"""
    num, _, den = (text or "0").partition("/")
    return float(num) / float(den or 1) if float(den or 1) else 0.0


def duration(path) -> float:
    """整个文件多长（秒）。"""
    d = probe(path).get("format", {}).get("duration")
    if d in (None, "N/A"):
        raise MediaError(f"{path} 没写时长")
    return float(d)
