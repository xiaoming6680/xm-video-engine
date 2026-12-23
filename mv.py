#!/usr/bin/env python3
"""总入口：做一支 MV 要敲的命令都在这里，记不住就先敲 next，它会看项目走到哪一步，告诉你下一条敲什么。

  python mv.py doctor [--fix] [--cn]    查环境：缺什么、怎么装。--fix 直接装上；--cn 用国内镜像
  python mv.py new <目录> [--song 歌.flac] [--vertical]    建一个项目，装好依赖，歌也放好
  python mv.py flow                     制作流程：六步各做什么、人会看到什么、要人做什么。开工第一条回复就贴给人看
在项目里（项目根目录有一个同名的 mv.py，转到这里来）：
  python mv.py next                     走到哪一步了，下一步敲什么（会话断了、上下文被压缩了，先敲它）
  python mv.py song [歌.flac]           分析歌：节拍、小节、段落、鼓点、逐词歌词
  python mv.py listen                   出确认片给人听：拍子、段落、歌词对不对
  python mv.py serve                    开预览给人在浏览器里看（放后台）；look 会自己开，不用先敲它
  python mv.py look [12.5 | 10:14]      看图：关键几帧拼成一张，外加文字结论（看不了图的模型只读文字也行）
  python mv.py render [--from 秒 --to 秒] [--draft]    出片；--draft 出得快、只给人看样子
  python mv.py check [视频]             交付自检：黑帧、出错帧、闪光、音画对没对上、声音爆不爆
  python mv.py deliver [视频]           正式版：换上原曲音轨、压住峰值、再自检一遍
  python mv.py gen […]                  按 assets/prompts.json 生成图片等素材（哪家的模型都行，没有密钥就由你自己的生图工具出）
  python mv.py film [add 视频 | page | …]    收一版、逐段挑、锁定认可的段落（退回不丢东西）
  python mv.py api [词]                 查怎么用：不写词列出全部模块；写模块名（shot、moods、rows）打印它的说明；写别的词就搜（如 雾、撕裂）

每条命令跑完都会说下一步。出错时照最后一行说的做；还不行就把那几行原样告诉做片的人。
"""
import sys
from pathlib import Path

ENGINE = Path(__file__).resolve().parent
sys.path[:0] = [str(ENGINE / "tools")]


def main() -> int:
    for s in (sys.stdout, sys.stderr):
        s.reconfigure(encoding="utf-8", errors="replace")
    if sys.version_info < (3, 10):
        print(f"这个 Python 是 {sys.version.split()[0]}，引擎要 3.10 以上。装一个新的，再用它跑这条命令")
        return 2
    from mv import commands
    return commands.run(sys.argv[1:], __doc__)


if __name__ == "__main__":
    sys.exit(main())
