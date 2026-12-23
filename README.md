<div align="center">

<img src="docs/images/banner.webp" width="100%" alt="夜色里的人物特写，长发被风吹起，画面下方是混排字标 Video Engine 视频基础引擎">

# xm-video-engine

**给一首歌，让 AI Agent 做成一支 MV。**<br>
Agent 写一张镜头表，引擎负责听歌、打光、排字、出片，把片子拿给你审。

[![Agent](https://img.shields.io/badge/Agent-AGENTS.md-c4501b?style=for-the-badge&labelColor=0d0d10)](AGENTS.md)
[![three.js](https://img.shields.io/badge/three.js-WebGL2-c4501b?style=for-the-badge&labelColor=0d0d10&logo=threedotjs&logoColor=white)](app/src/engine)
[![Python](https://img.shields.io/badge/Python-3.10%2B-c4501b?style=for-the-badge&labelColor=0d0d10&logo=python&logoColor=white)](requirements.txt)
[![成片](https://img.shields.io/badge/%E6%88%90%E7%89%87-1080p60-2b2b33?style=for-the-badge&labelColor=0d0d10)](docs/做片指南.md)
[![许可](https://img.shields.io/badge/%E8%AE%B8%E5%8F%AF-GPL--3.0-2b2b33?style=for-the-badge&labelColor=0d0d10&logo=gnu&logoColor=white)](NOTICE.md)

<img src="https://readme-typing-svg.demolab.com?font=Noto+Serif+SC&amp;weight=600&amp;size=20&amp;duration=2800&amp;pause=1100&amp;color=FF7A3C&amp;center=true&amp;vCenter=true&amp;width=720&amp;height=40&amp;lines=%E4%B8%80%E8%A1%8C%E5%86%99%E4%B8%80%E4%B8%AA%E9%95%9C%E5%A4%B4%EF%BC%8C%E5%85%89%E3%80%81%E7%A9%BA%E6%B0%94%E5%92%8C%E5%8D%A1%E7%82%B9%E7%94%B1%E5%BC%95%E6%93%8E%E6%8E%A5%E5%A5%BD%3B%E6%8D%A2%E4%B8%80%E4%B8%AA%E8%AF%8D%EF%BC%8C%E6%95%B4%E5%9C%BA%E6%88%8F%E7%9A%84%E5%85%89%E9%83%BD%E6%8D%A2%E6%8E%89%3B%E4%BA%BA%E5%9C%A8%E7%BD%91%E9%A1%B5%E4%B8%8A%E5%AE%A1%E7%89%87%EF%BC%8C%E6%8F%90%E4%BA%A4%E4%BB%A5%E5%90%8E+Agent+%E8%87%AA%E5%B7%B1%E6%8E%A5%E7%9D%80%E6%94%B9" alt="一行写一个镜头，光、空气和卡点由引擎接好">

[拆开看](#拆开看) | [一句话开工](#一句话开工) | [制作流程](#制作流程) | [听歌和审片](#听歌和审片) | [一行一个镜头](#一行一个镜头) | [怎么运转](#怎么运转) | [文档](#文档)

</div>

## 拆开看

每一格都是引擎渲出来的。素材一共三样：两张立绘，一条用 Blender 渲的走廊。

<table>
<tr>
<td width="50%"><img src="docs/images/shot.webp" width="100%" alt="同一个镜头依次加上后景、立绘、打光、空气、成像、字"></td>
<td width="50%"><img src="docs/images/mood.webp" width="100%" alt="同一张立绘在同一条走廊里，依次是冷夜、日落、红灯、高潮、只有人和黑"></td>
</tr>
<tr>
<td><b>一个镜头</b><br>后景、立绘、打光、空气、成像、字，六样东西一层层叠上去。镜头表里各写一项。</td>
<td><b>换一个词</b><br>立绘和后景都没动，只改了 <code>mood</code>，光、空气、调色一起换。一共九种情境。</td>
</tr>
<tr>
<td width="50%"><img src="docs/images/light.webp" width="100%" alt="立绘从原画到压暗、加轮廓光、包边、影子和倒影、成像"></td>
<td width="50%"><img src="docs/images/hair.webp" width="100%" alt="先是静止的立绘，再用橙色标出会动的发丝，最后随风摆动"></td>
</tr>
<tr>
<td><b>给立绘打光</b><br>一张平光的立绘，按场景里灯的方向重新算明暗，脚下补上影子和倒影。</td>
<td><b>头发和衣摆</b><br>引擎自己找出细的地方，只让它们随风摆，脸和身体不动。不用标骨线。</td>
</tr>
<tr>
<td width="50%"><img src="docs/images/cut.webp" width="100%" alt="四种离场和四种进场：散成网点、跳切闪、散成颗粒、过曝、甩走、冲亮、只剩高光、亮起来"></td>
<td width="50%"><img src="docs/images/words.webp" width="100%" alt="英文和中文依次散开归位、砸下来、换位滑入、边数边对上"></td>
</tr>
<tr>
<td><b>怎么走，怎么来</b><br>散成网点、甩走、过曝、冲亮……离场和进场各写一个词，这里放慢了一倍。</td>
<td><b>字的动法</b><br>一行写一段字。字和画面分两路走，画面糊掉的时候字照样利落。</td>
</tr>
<tr>
<td width="50%"><img src="docs/images/lamps.webp" width="100%" alt="同一条走廊，灯管单独亮、门和走廊单独亮、两组灯跟着鼓点亮"></td>
<td width="50%"><img src="docs/images/back.webp" width="100%" alt="立绘后面依次是烟、隧道、放射光、光斑墙"></td>
</tr>
<tr>
<td><b>调灯不用重渲</b><br>Blender 里按灯分组渲一次，合成时再给亮度，每组灯可以各跟各的鼓点。</td>
<td><b>程序画的后景</b><br>烟、隧道、放射光、光斑墙，不要任何素材。颜色、快慢、疏密都是参数。</td>
</tr>
</table>

<p align="center"><img src="docs/images/demo.webp" width="78%" alt="示例片：片名、夜里的全身、日落特写、放射光字卡、霓虹特写、只有人和黑"><br><b>仓库自带的示例片</b><br>17 秒，两张立绘，后景、光、字和转场都来自一张八行的<a href="app/src/shots.ts">镜头表</a>。新建项目就能渲。</p>

## 一句话开工

把下面这段发给你的 Agent，方括号里换成自己的：

```text
把 https://github.com/xiaoming6680/xm-video-engine 克隆到本地，先完整读根目录的 AGENTS.md，照它装好环境。
然后把制作流程列给我看，每走完一步告诉我到哪了、需要我做什么。
歌在【歌的路径】，我想要【一种感觉，比如：深夜一个人骑车回家，孤独但不丧】。
```

它会自己装环境、建项目，先给你一张流程表，再一步步来。说不清想要什么也没关系，它一次只问你一两件事；想省心就说“你定”。

| Agent | 怎么接上 |
|---|---|
| Claude Code、Codex、Cursor、GitHub Copilot、OpenCode | 打开仓库或项目文件夹，自动读说明 |
| 通义 Qwen Code、Qoder、腾讯 CodeBuddy、Kimi Code、智谱 ZCode、MiniMax Code、DeepSeek Harness | 同上，读根目录的 `AGENTS.md` |
| 字节 Trae | 自带 `.trae/rules`，把文件夹设为可信即可 |
| 百度 Comate，以及别的能读文件、能跑命令的 Agent | 发上面那段话就行 |

也可以装成技能，以后在任何文件夹说“给这首歌做个 MV”就会用它：

```bash
npx skills add xiaoming6680/xm-video-engine --skill make-music-video
```

> [!NOTE]
> 各家的接法照它们的官方文档配置，还没有逐家实测，接不上欢迎提 Issue。模型看不了图也能做：每次看图都附带文字结论，指出哪里报错、发灰、字出框、闪光超限，好不好看由你把关。

## 制作流程

六步，每一步都先给你看，你点头再往下走。

| | 步骤 | Agent 做 | 你会看到 | 需要你 |
|---|---|---|---|---|
| 1 | **听歌** | 分析节拍、段落、鼓点和歌词 | 一个网页，放着歌标出听到的声音 | 给歌；听一遍，不对的当场改 |
| 2 | **定方向** | 把想法说成两三种具体的画面 | 几种方向的描述或参考图 | 挑一种；不想挑就说“你定” |
| 3 | **先做一幕** | 做最能代表方向的那一段 | 几张画面和几秒样片 | 说哪里喜欢、哪里要改 |
| 4 | **铺开整支** | 照认可的样子把镜头做完 | 整支样片，在审片页里看 | 边看边记意见，看完一次提交 |
| 5 | **精修检查** | 只重做要改的段落，查技术问题 | 正式画质的成片和检查结果 | 带声音完整看一遍 |
| 6 | **交付** | 换上原曲的声音，再查一遍 | 正式版文件和署名清单 | 拿去发布 |

走到哪一步，Agent 的回复都带一行进度：

```text
✓ 听歌  →  ✓ 定方向  →  ▶ 先做一幕  →  ○ 铺开整支  →  ○ 精修检查  →  ○ 交付　（第 3 步，共 6 步）
```

每一步怎么说、看什么，见[做片指南](docs/做片指南.md)。

## 听歌和审片

整个流程里要人动手的地方有两处，各有一个网页。点完确认或提交，等在那头的 Agent 自己接着做，不用再回到对话里描述。

### 听歌确认

<img src="docs/images/listen.webp" width="100%" alt="听歌确认页：上方是小节号、段落和各轨响度，中间是底鼓、拍手、踩镲、贝斯、人声、歌词等十几行滚动时间表，下方是按段落上色的全曲总览">

- **听得出**：放歌时叠上节拍声，也可以单独听鼓、贝斯、人声、伴奏
- **看得见**：底鼓、军鼓、踩镲、镲片、上升音效、停顿、各轨响度、逐词歌词，全在一条时间轴上，和鼓声的波形对着看
- **有数字**：鼓点离节拍差几毫秒，多少小节的强拍上有底鼓
- **当场改**：减半、加倍、挪强拍，或者跟着歌敲八下校准；段落拖边界、改名字；歌词按住一行左右挪

<sub>图里的歌词是占位的句子。</sub>

### 审片

<img src="docs/images/review.webp" width="100%" alt="审片页：在画面上框住一行字写意见，认可一段，提交，新版到了以后逐条验收，按住 B 对照改之前的样子">

- **边放边记**：按回车写一句，或者在画面上拖一个框指着说，存下就接着放
- **新版只看改过的**：引擎自动比出哪几秒变了，按 N 跳过去循环播放，旁边写着你的意见和 Agent 怎么改的
- **按住 B 看改之前**，同一时刻，松手就回来
- **认可过的有人看着**：之后每一版都会核对，动到了就报出来。旧版全部留着，随时能退回

两个页面都能只用键盘操作，按键写在悬停提示里。

## 一行一个镜头

```ts
{ id: 'drop', from: bar(16), to: bar(18), mood: 'neon',
  back: '/assets/blender/hall',
  subject: { art: '/assets/cut/hero.png', height: 1200, at: [900, 1200] },
  words: [{ text: '抬头', at: [1640, 230], size: 128, face: 'C', vertical: true, move: 'flick' }],
  camera: { push: 0.12, hand: 0.4 }, enter: 'flash', leave: 'dots', ghost: true }
```

| 写什么 | 引擎接好什么 |
|---|---|
| `from` `to` | 对着小节写。改了节拍，镜头跟着走 |
| `mood` 九种情境 | 一整套灯、空气、泛光、调色；差一点就只改其中一项 |
| `back` | 图片、Blender 渲的镜头、实拍抽的帧，或者程序画的后景 |
| `subject` | 按场景打光、影子和倒影、随风摆、呼吸、眨眼 |
| `words` 八种进场、五种离场 | 排版、混排字体、逐字到位；歌词只写行号，唱到哪个词哪个词进来 |
| `camera` `enter` `leave` | 远近错开的推拉摇移、手持晃动、运动模糊；七种进场、六种离场 |

装不下的画面可以自己写场景：图层、关键帧、形状、粒子、着色器、three.js 都在，和镜头表混着排。写法见[镜头表](docs/镜头表.md)和[自己写场景](docs/场景渲染.md)。

## 怎么运转

```mermaid
flowchart LR
    song([一首歌]) --> hear[听歌<br/>节拍、段落<br/>鼓点、歌词]
    hear -- 你听一遍 --> shots[镜头表<br/>shots.ts]
    art([立绘、图片]) --> shots
    blender([Blender 镜头<br/>实拍素材]) --> shots
    shots --> light[画面<br/>打光、空气<br/>成像、运动模糊]
    shots --> type[字<br/>单独一路]
    light --> film(你审片)
    type --> film
    film -- 意见 --> shots
    film -- 都认可，自检 --> out([成片])
    out ~~~ pad["&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;"]
    classDef a fill:#0d0d10,stroke:#c4501b,color:#f4f1ee
    classDef b fill:#4a1f0c,stroke:#ff7a3c,color:#fff
    classDef c fill:#ff7a3c,stroke:#ff7a3c,color:#0d0d10
    classDef none fill:none,stroke:none,color:transparent
    class song,art,blender,out b
    class hear,shots,light,type a
    class film c
    class pad none
```

| 部分 | 做法 |
|---|---|
| 画面 | three.js 和 WebGL2 逐帧画，在线性光里算，最后一起做一次成像。<br>一帧里取几个时刻叠起来就是运动模糊，取几个由引擎按动得多快决定 |
| 听歌 | 人声和四轨分离，再从分轨上量节拍和鼓点；歌词逐词对齐，中文、日文、韩文、英文都行 |
| 看图 | 常驻预览开着，改完几秒钟看到关键几帧拼成的一张图，加上文字结论 |
| 出片 | 几路并行，帧数精确，中途断了接着渲，只改几处就只渲那几段 |
| 版本 | 每一版连同当时的代码一起留着，按歌的时间对齐，逐段可以混着挑 |
| 检查 | 黑帧、出错的帧、闪光、音画偏移、爆音、色彩标签，交付前过一遍 |

## 生图用哪家都行

要什么图写在一份清单里，一条命令出齐，换家只改一行配置。

| 接法 | 有哪些 |
|---|---|
| 接口，密钥放环境变量 | 火山方舟 Seedream、阿里百炼千问图像、可灵、MiniMax、智谱、硅基流动、魔搭、OpenAI、FLUX |
| 本机 | ComfyUI 工作流、Codex 内置生图 |
| 什么都没有 | 引擎列出待生成清单，由 Agent 用自带的生图工具逐张出，引擎验收、抠底 |

出不了透明底的，引擎会让它画在纯绿底上再自动抠。

> [!NOTE]
> 真出过图的目前只有 Codex。其余各家照官方文档写好，用本机的假接口测过流程，第一次用先只出一张看看。

## 自己敲命令

需要 Python 3.10 以上、[ffmpeg](https://ffmpeg.org)、[bun](https://bun.sh)、Edge 或 Chrome。缺什么 `doctor` 会说，也能替你装。

```bash
git clone https://github.com/xiaoming6680/xm-video-engine.git
cd xm-video-engine
python mv.py doctor --fix                     # 查环境、装依赖；国内网络加 --cn
python mv.py new ../我的MV --song 歌.flac      # 建项目
```

| 在项目里 | 做什么 |
|---|---|
| `python mv.py flow`、`next` | 制作流程，走到哪了；下一步敲什么 |
| `python mv.py song`、`listen` | 分析歌；打开听歌确认页 |
| `python mv.py look 12.5` | 看第 12.5 秒附近 |
| `python mv.py render --draft`、`review` | 出样片；打开审片页，等意见 |
| `python mv.py render`、`check`、`deliver` | 正式画质、自检、换上原曲音轨 |
| `python mv.py gen` | 批量出素材 |
| `python mv.py api 撕裂` | 按画面上看到的样子查怎么写 |

Windows 上 `python` 打不开就换成 `py -3`，macOS、Linux 用 `python3`。

## 文档

| 给谁 | 文档 |
|---|---|
| 做片的人 | [做片指南](docs/做片指南.md)：每一步怎么说、看什么 |
| Agent | [AGENTS.md](AGENTS.md)：入口；[能力地图](docs/README.md)：想要什么效果用什么 |
| 写画面 | [镜头表](docs/镜头表.md)、[文字动法](docs/文字动法.md)、[自己写场景](docs/场景渲染.md)、[图层和动作](docs/图层和动作.md)、[三维镜头](docs/三维镜头.md) |
| 对照和检查 | [复刻配方](docs/复刻配方.md)、[检查和评审](docs/检查和评审.md)、[音乐分析](docs/音乐分析.md) |
| 改引擎 | [改引擎](docs/改引擎.md) |

<details>
<summary>目录结构</summary>

```text
mv.py            总命令，从这里进
app/             画面：镜头表、情境、打光、字、成像、出片
  src/shots.ts   示例片的镜头表，新项目从它改起
  src/engine/    底座
  src/library/   可选的配方和示例场景
analysis/        听歌：分轨、节拍、段落、鼓点、歌词
tools/           审片、检查、素材生成、Blender、配乐
tts/             配音
docs/            文档
```

</details>

<details>
<summary>常见问题</summary>

**自带歌吗？** 不带。`audio/` 里是脚本合成的 17 秒测试曲，没有歌也能先拿它试。歌词文件只在本机按时间使用，不会打印到对话里。

**要显卡吗？** 出片用浏览器的 WebGL2，有独立显卡会快很多。分析歌用 NVIDIA 显卡更快，没有也能跑。只在 Windows 11 和 RTX 5070 Ti Laptop 上完整跑过。

**出片要多久？** 17 秒的示例片，样片约 1 分钟，正式画质约 2 分钟（RTX 5070 Ti Laptop）。只改了一段就只渲那一段。

**做竖屏？** 建项目时加 `--vertical`。

**以前用旧版建的项目会受影响吗？** 不会。项目里的画面代码是复制出去的，引擎更新不会改它。

**怎么更新引擎？** 在引擎目录里 `git pull`。

</details>

## 许可和致谢

本项目自己的代码和文档按 [GPL-3.0-or-later](LICENSE) 发布，第三方部分保留各自的许可，见 [NOTICE.md](NOTICE.md)。用它做出来的视频归你。

- 引擎核心来自 [mexicat/pdoom-video](https://github.com/mexicat/pdoom-video)（Giacomo Magnanini，MIT）
- 部分效果和配乐音效库照 [Vincentwei1021/mg-styles-15](https://github.com/Vincentwei1021/mg-styles-15)（MIT）重写或收录；乐器采样来自 VCSL（CC0）
- 几段效果练习参考了 B 站《当 (•ω•) 被运行之后……》和 [guiguisocute/bad-time-mv](https://github.com/guiguisocute/bad-time-mv) 的画面手法，代码是重写的
- 字体为 OFL，纸纹贴图为 CC0；示例片的两张立绘由 AI 生成；其他参考过的仓库见 [third_party/README.md](third_party/README.md)

<details>
<summary>English</summary>

Hand your coding agent a song and get a music video back. The agent writes a shot list, one line per shot: background, character, mood, words, camera, how it enters and leaves. The engine separates the stems, finds the beats, sections, drum hits and word timings, relights the character art to match the scene, lays out the type, renders 1080p60 with motion blur, and checks the result. People step in on two web pages: one to confirm what the engine heard, one to review each cut and leave notes on the picture. When they submit, the waiting agent picks the notes up and keeps going.

To start, tell your agent: *Clone https://github.com/xiaoming6680/xm-video-engine, read AGENTS.md in full and follow it. My song is at [path]; I want it to feel like [mood].* It works with any agent that can read files and run commands. The interface and docs are in Chinese. Code is GPL-3.0-or-later; videos you make with it are yours.

</details>

<img src="https://capsule-render.vercel.app/api?type=waving&amp;height=120&amp;section=footer&amp;color=0:0d0d10,55:4a1f0c,100:c4501b" width="100%" alt="">
