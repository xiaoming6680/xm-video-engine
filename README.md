<div align="center">

# xm-video-engine

**给一首歌，让 AI Agent 做成一支 MV。**

听歌、写镜头、打光、排字、出片、检查、留版本。<br>
Agent 写一张镜头表，引擎把它变成 1080p60 的画面。

*Hand your coding agent a song. It writes a shot list; the engine lights it, times it to the beat and renders it.*

[![GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-1f2937)](NOTICE.md)
![Agents](https://img.shields.io/badge/agents-AGENTS.md%20%2B%20Skills-1f2937)
![Stack](https://img.shields.io/badge/three.js%20%2F%20GLSL%20%2F%20Canvas%20%2F%20Blender-1f2937)

[一句话开工](#一句话开工) &nbsp;|&nbsp; [制作流程](#制作流程) &nbsp;|&nbsp; [镜头表](#一行一个镜头) &nbsp;|&nbsp; [生图用哪家都行](#生图用哪家都行) &nbsp;|&nbsp; [文档](#文档)

<br>

<img src="docs/images/demo.webp" alt="仓库自带的示例片：片名、夜里的全身、日落特写、放射光字卡、霓虹特写、只有人和黑" width="880">

<sub>仓库自带的示例片，新建项目就能渲。素材只有两张立绘，后景、光、字和转场都来自一张八行的<a href="app/src/shots.ts">镜头表</a>。</sub>

</div>

<br>

## 一句话开工

把下面这段发给你的 Agent，方括号里换成自己的：

```text
把 https://github.com/xiaoming6680/xm-video-engine 克隆到本地，先完整读根目录的 AGENTS.md，照它装好环境。
然后把制作流程列给我看，每走完一步告诉我到哪了、需要我做什么。
歌在【歌的路径】，我想要【一种感觉，比如：深夜一个人骑车回家，孤独但不丧】。
```

它会自己装环境、建项目，先给你一张流程表，再一步步来。说不清想要什么也没关系，它一次只问你一两件事；想省心就说“你定”。

**支持哪些 Agent**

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

模型看不了图也能做：每次看图都附带文字结论（哪里报错、发灰、字出框、闪光超限），照着改，最后由你把关好不好看。

<sub>各家的接法照它们的官方文档配置，还没有逐家实测。哪家接不上，欢迎提 Issue。</sub>

## 制作流程

六步，每一步都先给你看，你点头再往下走。

| | 步骤 | Agent 做 | 你会看到 | 需要你 |
|---|---|---|---|---|
| 1 | **听歌** | 分析节拍、段落、鼓点和歌词 | 一段确认片，数字踩着拍子跳 | 给歌；听一遍，说拍子对不对 |
| 2 | **定方向** | 把想法说成两三种具体的画面 | 几种方向的描述或参考图 | 挑一种；不想挑就说“你定” |
| 3 | **先做一幕** | 做最能代表方向的那一段 | 几张画面和几秒样片 | 说哪里喜欢、哪里要改 |
| 4 | **铺开整支** | 照认可的样子把镜头做完 | 整支样片，能一段一段挑 | 逐段说行不行，认可的锁住 |
| 5 | **精修检查** | 只重做要改的段落，查技术问题 | 正式画质的成片和检查结果 | 带声音完整看一遍 |
| 6 | **交付** | 换上原曲的声音，再查一遍 | 正式版文件和署名清单 | 拿去发布 |

走到哪一步，Agent 会带上一行进度：

```text
✓ 听歌  →  ✓ 定方向  →  ▶ 先做一幕  →  ○ 铺开整支  →  ○ 精修检查  →  ○ 交付　（第 3 步，共 6 步）
```

每一步怎么说、看什么，见[做片指南](docs/做片指南.md)。

## 一行一个镜头

```ts
{ id: 'drop', from: bar(16), to: bar(18), mood: 'neon',
  back: '/assets/blender/hall',
  subject: { art: '/assets/cut/hero.png', height: 1200, at: [900, 1200] },
  words: [{ text: '抬头', at: [1640, 230], size: 128, face: 'Cc', vertical: true, move: 'flick' }],
  camera: { push: 0.12, hand: 0.4 }, enter: 'flash', leave: 'dots', ghost: true }
```

后面是什么、人在哪、什么情境、写什么字、镜头怎么走、怎么进来怎么走。写完这一行，光、空气、成像、运动模糊和卡点都接好了。

### 换一个词，就是另一场戏

同一张立绘、同一个后景，只改 `mood`：

<img src="docs/images/moods.webp" alt="九种情境：平面、棚光、白天、日落、冷夜、霓虹、红灯、只有人和黑、高潮" width="880">

### 立绘站进场景里

引擎按场景的灯给立绘重新打光：边光、环境色、漫光包边、脚下的影子和倒影，头发和衣摆会随风动。

<img src="docs/images/light.webp" alt="同一张立绘：直接贴上去、红灯情境、日落情境" width="880">

### 字和画面分开走

画面糊掉、散成网点、过曝的时候，字照样利落。歌词写行号，唱到哪个词，哪个词进来。

镜头表装不下的画面，可以自己写场景：图层、关键帧、形状、粒子、着色器、three.js 都在，Blender 渲的镜头和实拍素材也能放进来。

<details>
<summary><b>更多画面</b>：图层和动作零件、效果库</summary>
<br>
<img src="docs/images/ae.webp" alt="九个零件示例：文字动画、形状层、笔顺描线、图层、混合模式、排字、统一摄像机、2.5D 舞台、关键帧缓动" width="880">
<br><br>
<img src="docs/images/effects.webp" alt="九个效果库示例：手绘火柴、纸片拼贴、一笔画、花字、液态字、玻璃、云海、体素字、贴纸拍落" width="880">
</details>

## 画面之外的事

| | |
|---|---|
| **听得准** | 节拍、小节、段落、鼓点、逐词歌词（中文、日文、韩文、英文），分析完出一支确认片让你听 |
| **看得快** | 常驻预览开着，改完几秒内看到关键几帧拼成的一张图，加上文字结论 |
| **出得稳** | 逐帧渲染，帧数精确；中途断了接着渲；自动判断每帧要多少运动模糊 |
| **丢不了** | 每一版都留着，几版并排在同一个时钟上挑，认可的段落锁住，退回哪版都行 |
| **查得细** | 黑帧、出错的帧、闪光、音画偏移、爆音、色彩标签、卡点偏差，交付前过一遍 |

<details>
<summary><b>看看长什么样</b>：确认片、挑选页、把动作变成图</summary>
<br>
<img src="docs/images/beatcheck.webp" alt="分析确认片：小节号随强拍跳动，下面是鼓点、歌词轨和段落条" width="880">
<br><br>
<img src="docs/images/pick.webp" alt="挑选页：四个段落、三个版本并列播放，右侧是 Agent 的提问和选择按钮" width="880">
<br><br>
<img src="docs/images/see.jpg" alt="上半是一段动画的抽帧表，下半是两条关键帧曲线" width="880">
</details>

## 生图用哪家都行

要什么图写在一份清单里，一条命令出齐，换家只改一行配置。

| 接法 | 有哪些 |
|---|---|
| 接口，密钥放环境变量 | 火山方舟 Seedream、阿里百炼千问图像、可灵、MiniMax、智谱、硅基流动、魔搭、OpenAI、FLUX |
| 本机 | ComfyUI 工作流、Codex 内置生图 |
| 什么都没有 | 引擎列出待生成清单，由 Agent 用自带的生图工具逐张出，引擎验收、抠底 |

出不了透明底的，引擎会让它画在纯绿底上再自动抠。

<sub>目前真出过图的是 Codex；其余各家照官方文档写好，用本机假接口测过流程。第一次用先只出一张看看。</sub>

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
| `python mv.py flow` | 把制作流程列出来，标着走到哪了 |
| `python mv.py next` | 下一步敲什么 |
| `python mv.py song`、`listen` | 分析歌；出确认片 |
| `python mv.py look 12.5` | 看第 12.5 秒附近 |
| `python mv.py render`、`check`、`deliver` | 出片、自检、正式版 |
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

## 许可和致谢

本项目自己的代码和文档按 [GPL-3.0-or-later](LICENSE) 发布，第三方部分保留各自的许可，见 [NOTICE.md](NOTICE.md)。用它做出来的视频归你。

- 引擎核心来自 [mexicat/pdoom-video](https://github.com/mexicat/pdoom-video)（Giacomo Magnanini，MIT）
- 部分效果和配乐音效库照 [Vincentwei1021/mg-styles-15](https://github.com/Vincentwei1021/mg-styles-15)（MIT）重写或收录；乐器采样来自 VCSL（CC0）
- 几段效果练习参考了 B 站《当 (•ω•) 被运行之后……》和 [guiguisocute/bad-time-mv](https://github.com/guiguisocute/bad-time-mv) 的画面手法，代码是重写的
- 字体为 OFL，纸纹贴图为 CC0；示例片的两张立绘由 AI 生成；`audio/`、`data/` 里是脚本合成的测试曲，不含任何歌曲；其他参考过的仓库见 [third_party/README.md](third_party/README.md)
