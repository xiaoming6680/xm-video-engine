---
name: make-music-video
description: 给一首歌做 MV、歌词视频、动态排版、片头、宣传短片（make a music video, lyric video, kinetic typography or title sequence from a song）。用 xm-video-engine 引擎：分析节拍和歌词，写一张镜头表就出 1080p60 成片，带打光、运动模糊、转场、检查和交付。人说「给这首歌做个 MV」「做歌词视频」「做个卡点视频」「做片头」时用。
---

# 给一首歌做 MV

1. **找引擎。** 当前目录或上级目录有 `mv.py` 就用它。没有就克隆到人方便找的地方（先说一声放哪）：
   `git clone https://github.com/xiaoming6680/xm-video-engine.git`
2. **读说明。** 在引擎目录里就完整读引擎根目录的 `AGENTS.md`，在项目里就读项目的 `AGENTS.md`，照它做。
3. **第一条回复先给流程。** 运行 `python mv.py flow`，把打印的流程表原样贴给人，再问第一件要对方定的事。以后每走完一步，回复开头贴一行进度（`python mv.py next` 的第一行）。
4. **不知道下一步时** 运行 `python mv.py next`（`python` 不行换 `py -3` 或 `python3`）。

做的时候记住三件事：一次只问人一两个问题；每改一处就 `python mv.py look <秒>` 看图；歌词文件不打开、不打印，只写行号。
