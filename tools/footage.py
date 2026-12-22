"""视频素材抽成序列帧：给 app 里的 footage 图层用（engine/plate.ts 的 loadFootage、engine/layers.ts 的 footage）。

为什么要抽帧：浏览器里 <video> 跳到某一帧不保证准，导出又是一帧一帧、子帧任意顺序地渲；抽成图片后每一帧都确定。

  # 在项目根目录跑：写到 assets/footage/<名字>/（00001.jpg … + meta.json）
  python tools/footage.py 素材/采访.mp4 --name interview
  python tools/footage.py clip.mov --name logo --png              # 带透明通道（ProRes 4444、PNG 序列、WebM alpha）用 PNG
  python tools/footage.py clip.mp4 --name a --from 3.5 --to 9     # 只要原片 3.5–9 秒
  python tools/footage.py clip.mp4 --name a --fps 30 --width 1280 # 改帧率、缩小（高按比例）
  python tools/footage.py --test demo                             # 不要原片：ffmpeg 生成 4 秒测试片（帧号、色条、走动的块）

场景里：
  clip = await loadFootage(this.ctx.renderer, '/assets/footage/interview');   // init 里
  comp.layers = [{ name: 'clip', footage: clip, start: 12.0 }];               // 素材的 0 秒在合成的 12 秒；size 自动 = 帧尺寸
  prepare(t, t0, t1) { return this.comp.prepare(t, t0, t1); }                 // 导出时等帧读完

颜色：按片子自己的标签解（没写标签的高清片按 BT.709），存 JPG、PNG 都不偏色；HDR 素材先自己转成 SDR。帧号从 1 开始。assets/footage/ 不进 git。
重抽同一个名字会换掉上一次抽的帧。目录里有别的文件（比如你自己放的照片）就停下报错，什么都不删；抽到一半失败时上一次的帧也还在。
"""
import argparse
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent / "qa"))
from frames import MediaError, begin_sequence, cli, extract, ffmpeg, finish_sequence, video  # noqa: E402


def make_test_clip(d: Path) -> Path:
    """4 秒、30 帧、1280×720 的测试片：色条、走动的块、左上角的帧号（从 1 数，和抽出来的文件名一样）。"""
    ffmpeg("-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=4",
           "-vf", "drawtext=text='%{frame_num}':start_number=1:x=40:y=40:fontsize=96:fontcolor=white:box=1:boxcolor=black@0.6",
           "-c:v", "ffv1", "-pix_fmt", "bgr0", d / "test.mkv")
    return d / "test.mkv"


def take(src: Path, out: Path, a, source: str) -> None:
    v = video(src)
    if v.hdr:
        print("注意：这是 HDR 片，没有做色调映射，颜色会发灰；要准就先转成 SDR")
    first, last = v.span(a.t0, a.t1)
    even = a.fps or (v.fps if v.stamps is not None else None)       # 图层按恒定帧率读：帧率不恒定的先补成平均帧率
    n = extract(src, begin_sequence(out), first, last, 1, even, a.width, a.png)
    if not n:
        raise MediaError("一帧都没抽出来：检查 --from / --to 是不是超出了片长")
    w, h = v.fit(a.width) if a.width else (v.width, v.height)
    fps = a.fps or v.fps
    finish_sequence(out, {"fps": fps, "first": 1, "last": n, "width": w, "height": h, "pattern": f"#####.{'png' if a.png else 'jpg'}",
                          "duration": n / fps, "source": source})
    print(f"{out}：{n} 帧，{w}×{h}，{fps:g} fps（{n / fps:.2f} 秒）")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("src", nargs="?", help="视频文件")
    ap.add_argument("--name", help="输出目录名（assets/footage/<name>/），默认用文件名")
    ap.add_argument("--out", help="输出目录（给了就不用 assets/footage/<name>）")
    ap.add_argument("--from", dest="t0", type=float, help="从原片第几秒开始")
    ap.add_argument("--to", dest="t1", type=float, help="到原片第几秒")
    ap.add_argument("--fps", type=float, help="改帧率（默认原片的；帧率不恒定的片子会补成平均帧率）")
    ap.add_argument("--width", type=int, help="缩到这个宽（高按比例，取偶数）")
    ap.add_argument("--png", action="store_true", help="存 PNG（保留透明通道），默认 JPG")
    ap.add_argument("--test", metavar="NAME", help="生成测试片当素材：4 秒、30 fps、1280×720，带帧号")
    a = ap.parse_args()
    if not a.test and not a.src:
        ap.error("要给视频文件，或者 --test <名字>")
    out = Path(a.out) if a.out else Path("assets/footage") / (a.test or a.name or Path(a.src).stem)
    if a.test:
        with tempfile.TemporaryDirectory() as d:
            take(make_test_clip(Path(d)), out, a, "testsrc2")
    else:
        take(Path(a.src), out, a, a.src)


if __name__ == "__main__":
    cli(main)
