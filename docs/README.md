# 能力地图

给 Agent 查的。人想知道每一步怎么说，看[做片指南](做片指南.md)。

引擎是模型的器官，管画面之外的事：耳朵（分析歌）、眼睛（联系表、运动曲线、洋葱皮）、手（逐帧准确出片、交付）、记性（`TREATMENT.md` 记要求，`film.py` 留版本）、嘴（配音、配乐、音效），再加一套交付前的体检。这些事不用每次从头摸索，少返工。

**画面方向谁来定都行**：人定大方向和想要的几幕，你照着做；或者全交给你，你出几个方向让人挑。具体怎么画由你定，下面的技术栈对照、AE 式零件和效果库都只是选项，自己写得更好就不用。

工具文件开头都写了用法；命令在项目根目录运行，`<引擎>` 是这个仓库的路径。文件开头写的 `python tools/x.py`，在引擎外面用时换成 `python <引擎>/tools/x.py`。

## 开工引导：和人一步步确认

人常常只给一首歌和一句“做个 MV”。一口气猜完整片再被推翻，前面做的都白做；一次抛一长串问题，人也答不准。所以一步步来：每一步只确认一两件事，给人看具体的东西（选项、参考片、一两张静帧、一小段），人点头了再往下。已经说清楚的不问；人说“你定”就自己定，但每一步做完仍然给人看一眼。

大致的顺序（按片子调整，不是固定步骤）：

1. **目标**：要做到什么水准（先出个样子 / 正常发布 / 商业级、冲奖；评审要打到几分），见下面「目标」
2. **歌和范围**：用歌的哪一段、横屏还是竖屏、发哪里。分析完歌先给人听确认片（下面「流程工具 · 开工」），拍子和段落对上再往下
3. **方向谁来定**：人定大方向和想要的几幕，你照着做；或者全交给你，你出几个方向让人挑
4. **大方向**：一句话的概念，加一两支参考片（`film.py target add`）。人说的风格词先复述成具体画面再确认，见下面
5. **几幕**：每幕一两句，画面里有什么、发生什么、落在歌的哪段。人定的就照记；你提的给人挑
6. **一幕先做出来**：挑最能代表方向的一段先做，给人看，认可了再铺开
7. **素材和交付物**：角色、Logo、文案、封面、抖音版、字幕，用到时再问

每一步的回答连同原话、日期记进项目的 `docs/TREATMENT.md`（[模板](TREATMENT模板.md)）。会话压缩后读文件，不再问一遍。

**人说的风格词怎么接**：同一个词常常有完全不同的理解，不要直接套一种。先用自己的话复述两三种理解，最好配参考图或一张静帧，让人指“是这个”。下面是常见的几种理解，只当提问的起点，不对就听人的：

| 说法 | 可能指的是（举例，不全） |
|---|---|
| 极简 | 大留白、少元素的排版 / 单色几何图形 / 只留一个主体的干净镜头 |
| 科技感 | 深色底加细线和数据界面 / 冷光金属和玻璃的 3D / 故障、扫描线、终端字 |
| 电影感 | 宽画幅、浅景深、慢推镜 / 胶片颗粒和调色 / 有叙事的分镜和景别变化 |
| 可爱 | 圆润的角色和表情 / 糖果色、贴纸、Q 版 / 软乎乎的弹性动作 |
| 有质感 | 纸、布、金属这类真实材质 / 光影和景深做足 / 手工、实物、定格感 |
| 水墨 | 写意的墨晕和留白 / 工笔线描加淡彩 / 只借水墨元素的现代设计 |
| 像素 | 8-bit 游戏感 / 精细的像素插画 / 低分辨率加 CRT 的复古屏幕 |
| 拼贴 | 剪报杂志拼贴 / 照片和手绘混搭 / 低帧率一顿一顿的动画感 |
| 手绘 | 铅笔线稿 / 水彩、蜡笔这类画材 / 逐帧手绘动画 |
| 温暖治愈 | 暖色调的生活场景 / 柔光和慢节奏 / 手绘绘本感 |
| 年轻潮流 | 撞色和大字排版 / 街头、涂鸦、贴纸 / 快节奏卡点 |

**节奏**也一样先问：人想要舒缓还是冲击，再对着歌确认哪里该停、哪里该猛。大落点卡上，中间留出喘气的地方，通常不必每拍都动。

## 目标

开工时问到的目标说的是这支片要做到什么水准（先出个样子 / 正常发布 / 商业级、冲奖），人可以混着要（比如“整体正常，副歌冲奖”），看了第一幕也可以改。多方向候选、查论文和参考代码、整套自检、独立评审、逐帧检查、高子帧运动模糊这些环节，片子需要就用，不用等人开口。人自己说了时间或花费上限，就按人说的来。

人给了分数目标（比如“评审打到 8.5 分”）就记进 `TREATMENT.md`，评审时对照。分数只是参考，最后是人认可才算数，分数达标而人不满意时以人为准。

## 少返工的做法

- **能跑脚本的不要自己写**：听歌、导出、对齐偏移、拼连播、量响度和卡点，都用下面的现成工具
- **看图用常驻预览**：`cd app && bun scripts/render.ts serve` 开着，`bun scripts/shot.ts 12.5,13` 一张不到一秒，改了文件自动换上；不用每次从头启动
- **只渲改动的部分**：`render.ts video --from 秒 --to 秒` 只出一段；改一处就只重渲那一段
- **认可的就锁住**：`film.py lock` 之后不再碰，省掉“改坏了再改回来”
- **样片和成片用同一个帧率**：给人看的样片也按 60 帧出，不为了渲得快降到 30。降到 30 帧后，一两帧的闪、每秒十几刀的快切、拖影都和成片不一样（30 帧一帧约 33 ms，比这短的刀会被吞掉或挤到一起），人按样片给的意见会对不上成片。30 帧只留给 `beatcheck`、`animatic` 这类只对节拍、对分镜的确认片。要省时间就只渲改动的段落
- **说帧数要逐帧看过**：联系表、抽帧条用来通览；说某样东西停几帧、怎么到位、按什么步长动，要逐帧看过或量过，隔帧取样会凭空造出节奏和时长

## 流程工具

### 开工

| 想做 | 用 |
|---|---|
| 建项目 | `python <引擎>/tools/new_project.py <目录> [app analysis tools tts library skills]`。默认空项目，模块之后还能加 |
| 分析歌：节拍、段落、鼓点、逐词歌词（中文、日文、韩文、英文） | `python <引擎>/analysis/run.py 歌.flac`，见[音乐分析](音乐分析.md) |
| **分析确认**：分析完先给人听一遍，拍子、小节、段落、drop 对不对 | `cd app && bun scripts/render.ts beatcheck` 出确认片（放歌，数字跳在每个强拍上，标段落、鼓点、人声；要项目带 `app`）。不对就在 `data/song_config.json` 写速度和段落提示重跑，见[音乐分析](音乐分析.md) |
| **歌词确认**：逐词歌词对得准不准 | `python <引擎>/tools/lyric_check.py` 出检查片（`--compare` 并排比两份；歌词只进视频，你不看） |
| 记方向和人说过的话 | 项目的 `docs/TREATMENT.md` |
| 让 Gemini 看视频、听音频，出一份文字分析 | `python <引擎>/tools/gemini_video.py`（密钥放 `~/.gemini/key.txt`，用法见文件开头）；它按每秒几帧看，单帧和逐帧的说法要拿实测核对 |

### 版本和挑选

`tools/film.py`，详见文件开头。

| 想做 | 用 |
|---|---|
| 开工前用现成成片对齐方向 | `film.py target add 参考.mp4` |
| 收一版，不覆盖；查有没有动到认可的段落 | `film.py add 视频 --note 改了什么` |
| 收错了：改偏移或备注、拿掉 | `film.py edit 版本 --offset 秒`、`film.py drop 版本` |
| 让人逐段挑（单个切换或几版并列）、记瞬间、锁定、确认你的理解 | `film.py page`（放终端里跑；Agent 自己测试时加 `?mute`）、`film.py say 段号 "我打算……"` |
| 几个子代理并行做同一段的不同方向 | 各写各的场景文件，`render.ts video --query swap=<条目>:<场景> --from 段起 --to 段止` 渲，`film.py add` 收 |
| 拼一条带声音的连播 | `film.py assemble` |
| 把选择整理成拼合表、退回某一版的代码 | `film.py plan`、`film.py restore 版本` |

### 声音

| 想做 | 用 |
|---|---|
| 给成片叠音效、给没有歌的片子做配乐 | `tools/audio/`（[说明](../tools/audio/README.md)）；app 场景的 `cues()` 里写 `sfx: 'hit'`，`render.ts cues` 导出后 `sfx_mix.py --cues` 自动对齐 |
| 克隆音色读旁白 | `tts/`（[配音](配音.md)；要先 `new_project.py <项目> tts`） |
| 截取片段的结尾拖长最后一个音 | `tools/held_note_ending.py`；一般人声唱完收、伴奏淡出就够 |

### 合成和交付

| 想做 | 用 |
|---|---|
| 序列帧加音频成片，帧数精确；可接片头卡片 | `tools/frames_to_video.py` |
| 抖音版 | `tools/douyin_mux.py` |
| 封面：从静帧裁横竖两张、排标题 | `tools/cover_title.py`，或按这支片自己设计 |
| 几个渲染共用一张显卡：排队，一次只跑一个 | `tools/gpu_lock.py run --who 说明 -- 命令…`；`tools/blender/render.py` 渲整段时自己排（约定见[三维镜头](三维镜头.md)） |

### 检查

交付前想过一遍技术问题：`python <引擎>/tools/qa/selfcheck.py`（只有技术和卡点算问题，其余是参考）。真峰值、音画偏移、闪光、接缝、运动曲线、卡点、联系表，还有独立评审的提示词：[检查和评审](检查和评审.md)。看不到视频也能读动作：`render.ts curves`（关键帧曲线图配拍点）、`review.py onion`（洋葱皮）。

## 画面：什么效果用什么技术

任何能出序列帧的办法都行，出了帧交给 `tools/frames_to_video.py` 和 `film.py`。右列是引擎里现成的，可用可不用。

| 想要的效果 | 合适的技术 | 引擎里现成的（可选） |
|---|---|---|
| 歌词、片名、字的动画 | Canvas 2D 逐字画 | 先读[文字动法](文字动法.md)：`engine/textmoves.ts`（成品动法）、`engine/textanim.ts`（底下的零件） |
| 卡片、UI、MG | Canvas 2D、HTML/CSS、SVG | `engine/layers.ts` 的 `Comp` |
| 描边生长、路径动画、Logo、图标 | SVG / Canvas 路径 | `engine/shape.ts`、`engine/arrival.ts` + 效果 `reveal` |
| 手绘、像素、拼贴、逐张换画 | Canvas 2D 小画布、低帧率步进 | `engine/swap.ts`、图层的 `fps`；效果库的 tegaki、paper |
| 发光、水面、折射、颗粒、程序化背景、光线步进 | GLSL / WebGPU 着色器 | `FSPass`（`engine/gl.ts`）、`engine/effects.ts`、200 个 WebGPU 着色器 |
| 轻量 3D、摄像机运动、3D 字、导入模型 | three.js | `engine/world.ts`、`engine/space.ts`、`engine/model.ts` |
| 重 3D、真实材质、光追、角色；镜头会动的后景和前景 | Blender 出序列帧 | [三维镜头](三维镜头.md)、`tools/blender/`（[说明](../tools/blender/README.md)），序列帧进 app 用 `engine/plate.ts` |
| 灯跟着音乐亮灭、换颜色，不重渲 | Blender 分灯光组渲，合成时每组随时间给亮度和颜色 | 镜头表的 `groups` + `engine/plate.ts` 的 `PlateSet`，示例 `?relight` |
| 照着参考画面定三维机位 | 拿形状已知的东西当标尺，最小二乘反解 | `tools/blender/camfit.py`（[怎么用](三维镜头.md)） |
| 贴图、角色图、远处的景 | 生图。镜头会动时后景用三维渲染，不拿一张图铺满 | `tools/codex_gen.py`；抠图、拆层 `tools/assets/` |
| 实拍、视频素材 | 抽帧当图层 | `tools/footage.py` + 图层的 `footage` |
| 跟踪、稳定、抠主体、变速补帧 | OpenCV 光流 / 单应、SAM 2.1 | `tools/track.py`（点、平面、稳定）+ `engine/track.ts`、`tools/roto.py`、`tools/retime.py`（有 CUDA 用 `tools/retime_gpu.py`，快一个数量级、遮挡处不出黑斑）；绿幕用效果 `chromaKey` |
| 3D 东西放进实拍画面（反求摄像机） | 运动恢复结构 + 光束法平差 | `tools/camtrack.py` → `engine/track.ts` 的 `camera(t)`、`points`、`groundY`，示例 `?camtrack` |
| 粒子：火花、尘、雪、字散开 | 实例化的 three.js 点 | `engine/particles.ts`（当 three 图层用，跟合成摄像机） |
| 复古后期：CRT、VHS、故障、网点、调色 | 后期着色器 | `engine/post.ts` 的参数（默认全关），取值见[复刻配方](复刻配方.md) |
| 照着参考片复刻一个镜头 | 逐帧对照 | [复刻配方](复刻配方.md)、`tools/ref.py`、技能 `mv-refmatch` |
| 画面比参考灰、比参考亮 | 逐镜头对亮度分布 | `tools/ref.py tone --fit` → `app/src/grade.json` |
| 选字体、一个词混几种字 | 出对比图；按代号逐字挑字体 | `tools/font_sheet.py`；`library/kit/glyphs.ts` 的 `mix` |

`app/` 怎么写场景、怎么预览：[场景渲染](场景渲染.md)。

### 卡在技术上时：查论文和参考代码

卡在具体技术上、自己试了一两轮还不对时就查（比如水墨扩散、卡通描边、风格化后画面闪、布料液体、体积光）；定方向和审美靠参考片和人，不靠论文。

1. 先找带代码或演示的：有项目主页和视频的、arXiv 上带 GitHub 链接的、Shadertoy 上有人实现过的；能先看到效果，才知道值不值得读
2. 只读要用的部分：摘要 → 效果图 → 方法那一节，推导和实验对比跳过
3. 读完写四五行笔记进项目的 `TREATMENT.md`：解决什么、核心做法、关键参数、出处链接，下次不重读
4. 用论文的代码前看许可证：很多是非商用，本引擎是 GPL，不能随便拷进来
5. 做出来好用、又不替画面做决定的，可以回流到上面的技术栈对照或效果库，写明出处

### 动态文字

歌词和片名常常是 MV 里动得最多的东西，动得好不好，一眼就看得出来。动手之前先读[文字动法](文字动法.md)（规律、每种动法什么时候用、怎么写），别凭印象写淡入上移、逐字弹跳、随机乱码。示例 `?textanim`。

| 想做 | 用 |
|---|---|
| 主词进场：散开归位、砸下来、一个个数出来 | `engine/textmoves.ts` 的 `scatter`、`slam`、`step` |
| 中文短句进场：换位滑入、各闪各的 | `cross`、`flick` |
| 副词和小字：进二退一、轮流亮、直接到 | `type`、`swap`、`pop`，加 `slide` 整行滑回来 |
| 停留、离场 | `idle`；`drop`、`stretch`、`untype`、`burn`、`cut` |
| 按人声逐词进场 | `at: sung(lyrics.lines[n].words)` |
| 同一个词框里框外两种样子 | `lens` |
| 一个词混几种字体字重，像素字、哥特体 | `TextStyle.fonts`、`'字体名@字重'`，`library/kit/glyphs.ts` |
| 字旁边的方框、取景括号、引线、条形图、读数、条码 | `library/kit/marks.ts` |

### AE 式零件（可选）

**手法 → 写法**：按画面上看得见的事查，左边是发生了什么，右边是现成的写法。自己动手写之前先在这里找一眼，撕裂、先灰后彩、散成网点这些都有了；不合适就自己写，用不用随你。「效果」写进图层的 `effects`、调整层或时间线效果条，全部效果和参数在 `engine/effects.ts` 开头；怎么接见[场景渲染](场景渲染.md)「动作」一节，示例在预览网址后加参数。

**换镜头**（`engine/look.ts`，示例 `?look`）

| 画面上 | 写法 |
|---|---|
| 切过去闪一下：又亮又糊又褪色，各退各的 | `jumpFlash`；灰、彩一帧一帧交替用它的 `blink` |
| 从黑里亮起来，先灰后彩，由虚到实 | `develop`；重拍上更猛的用 `flare` |
| 切进来就过曝发白，几帧落回 | `blaze` |
| 走的时候散成噪点、散成网点、甩走、只剩高光、变黑 | `leave` 的 `'noise'`、`'dots'`、`'fling'`、`'gleam'`、`'black'` |
| 黑了一两帧，又灰着闪一下才真的没 | `leave` 的 `back` |
| 一块颜色扫过整屏，黑变红、白变青 | `clash`（效果 `wash`） |
| 换景时红、绿、蓝错开的重影 | 时间线条目的 `rgbTime` |
| 两个镜头叠着换：推走、擦掉、翻页、翻卡片、光圈、百叶窗 | 时间线条目的 `transition`；效果 `linearWipe`、`pageTurn`、`cardWipe`、`irisWipe`、`venetianBlinds`，示例 `?effects` |
| 只在切点前后几帧变色、冲白 | 跨切点的时间线效果条 + `frameFrom` |

**撕、抖、坏信号**

| 画面上 | 写法 |
|---|---|
| 一条条横着撕开、拉成丝 | 效果 `tear` |
| 方块、整行错位乱跳 | 效果 `blockGlitch` |
| 红蓝错开：整幅一样多，或越靠边越多 | 效果 `rgbSplit`、`radialSplit` |
| 震一下、冲一下；落地的余震 | 场景返回的 `shake`、`zoom`，或效果 `transform`；`engine/anim.ts` 的 `kick` |
| 像手拿着一样轻晃；纸片一顿一顿地抖 | `engine/anim.ts` 的 `wiggle`；`engine/util.ts` 的 `handJitter` |
| 老电视、录像带、数字故障、像素、印刷套色 | `engine/post.ts` 的 `crt`、`vhs`、`glitch`、`pixel`、`riso`，取值见[复刻配方](复刻配方.md) |

**散开、碎掉、换质感**

| 画面上 | 写法 |
|---|---|
| 散成颗粒，从一边散到另一边 | 效果 `blockDissolve` 加 `angle` |
| 变成网点，亮的地方点大；一直就是网点 | 效果 `dotDissolve`；`halftone` |
| 马赛克 | 效果 `mosaic` |
| 像玻璃一样碎开 | 效果 `shatter`（`engine/shatter.ts`），示例 `?deform` |
| 火花、尘、雪，东西散成粒子（发射器、重力、湍流） | `engine/particles.ts`，示例 `?particles` |

**光和颜色**

| 画面上 | 写法 |
|---|---|
| 整幅冲白；过曝发白但黑的还黑 | 效果 `exposure`；`overexpose` |
| 褪成灰；只留一个颜色；按亮度染成两三个颜色 | 效果 `desaturate`；`leaveColor`；`gradientMap` |
| 画面发灰，几个镜头色调不一 | `app/src/grade.json` 一个镜头一条曲线，`render.ts tone` 挑出发灰的 |
| 亮处发光，拖得很远 | 效果 `glow` 加 `deep`；整片一起用后期的 `bloom` |
| 光束、镜头光晕、漏光；浮雕、内外发光 | 效果 `lightRays`、`lensFlare`、`lightLeak`；`bevel`、`innerGlow`、`outerGlow`，示例 `?effects` |
| 灯照亮图层、投出影子 | Comp 的 `lights`、图层的 `material`，示例 `?lights`、`?lights=point` |

**动作和时间**

| 画面上 | 写法 |
|---|---|
| 快出慢停、蓄力、砸下（关键帧和 AE 式缓动）；预览里按 `g` 直接拖，存下来导出照它渲 | `engine/anim.ts` 的 `K` / `ae()`，`engine/tracks.ts` 的 `kfe`，示例 `?ease` |
| 弹出来带挤压；几个东西错开到；镜头慢半拍跟上，或提前半拍走 | `engine/anim.ts` 的 `pop`；`stagger`；`follow`、`lead`，示例 `?mg` |
| 沿着弧线走，头朝前 | `engine/anim.ts` 的 `motionPath`，示例 `?pathops` |
| 动得快的糊成一道；拖出几份残影；往后拖尾巴 | 导出时的 `--samples`；图层的 `echo`；效果 `directionalBlur` 的 `side: 'back'` |
| 一顿一顿像逐格拍的；一直循环 | 图层的 `fps`、`engine/util.ts` 的 `stepT`；`engine/anim.ts` 的 `loopOut` |
| 整段冻结、慢放、倒放 | 时间线条目的 `remap` |
| 自己编文字动画：按字的范围打帧、错峰、抖动、换字、空心，竖排、沿路径排字、字里填图案 | `engine/textanim.ts`，示例 `?textanim`、`?typeset` |
| 线稿描出、按笔顺写字、光一档一档亮开、擦掉；几张关键图换张 | `engine/arrival.ts` + 效果 `reveal`、`engine/swap.ts`，示例 `?reveal` |

**形状和变形**

| 画面上 | 写法 |
|---|---|
| 线自己画出来、虚线、一个变一排、线在抖、一个形状变成另一个 | `engine/shape.ts`，示例 `?shape` |
| 圆角、收缩膨胀、扭转、锯齿；几个形状并成一个，外轮廓照样描边、生长 | `drawShape` 的 `ops` / `merge`（`engine/pathops.ts`），示例 `?pathops` |
| 鼓起来、拧一下、起水波、弯成弧、卷成圈、像透过玻璃球看 | 效果 `bulge`、`twirl`、`ripple`、`bend`、`polar`、`spherize`，示例 `?effects` |
| 按住几个点拽着它动 | 效果 `puppet`（`engine/puppet.ts`），示例 `?deform` |

**图层和空间**

| 画面上 | 写法 |
|---|---|
| 图层：入出点、父子、3D 图层和摄像机、蒙版、效果栈、调整层、回声、逐层 fps、运动模糊 | `engine/layers.ts` 的 `Comp`，示例 `?layers` |
| 框里一个样、框外一个样；用一层的形状露出另一层 | 调整层加 `masks`；图层的 `matte` |
| 叠加、滤色、差值这些叠法；几层先合成一张再一起动 | 图层的 `mode`；`engine/precomp.ts`，示例 `?blend` |
| 字和 three.js 3D、Blender 镜头共用一台摄像机，互相遮挡 | `engine/space.ts` + 图层的 `three`，示例 `?space` |
| 2.5D 舞台：卡片站在地面、互相穿过、四角钉、朝向摄像机 | 图层的 `cornerPin`、`faceCamera`、`collapse`，示例 `?stage` |
| 给平面一点厚度 | 图层的 `extrude` |

### 效果库（可选）

以前做过的效果，放在 `app/src/library/`（[目录](../app/src/library/README.md)），新项目默认不复制。它们带着当时那支片的风格，不一定适合这支片，也不一定比你现写的好；用之前先确认合不合这支片的方向。

| 有什么 | 在哪 |
|---|---|
| 字符画、云海、体素、拼贴、手绘线、MG 动作、花字、液态、玻璃、MMD 等 | `app/src/library/`，示例 `?brush`、`?paper`、`?mg`、`?caption`、`?liquid`、`?glass`、`?sky`、`?voxel` |
| 200 个 WebGPU 着色器 | `app/src/library/vendor/shaders` |
| 调色预设（冷暗暖亮，泛光、光晕、色差、颗粒一起开） | `engine/post.ts` 的 `grade`、`PDOOM_LOOK` |
| 漫画墨线和网点 | `tools/blender/toon.py` |
| 一支拼贴 PV 的逐帧手法拆解 | [手法拆解](手法拆解_BV1WS456JEXS.md) |
| 水彩、水墨、纸偶等没收进来的参考代码 | `third_party/`（`python tools/fetch_refs.py` 拉取） |

## 其他

- 分析、抠图、深度模型怎么选，许可证：[模型选型](模型选型.md)
- `app` 的核心模块在 `app/src/engine/`，每个文件开头有说明。`config.ts` 是项目设置，`timeline.ts` 是剪辑表（表格见[场景渲染](场景渲染.md)末尾）
- 自测用的合成曲 `tools/make_test_song.py`；清晰度粗测 `tools/sharpness.py`；MMD 手臂反解 `tools/pose_arm.py`；参考片建拍子网格 `tools/grid_song.py`
- 自己写脚本要读视频里的帧时用 `tools/qa/frames.py`（`frame_at`、`iter_frames`、`decode`）：颜色矩阵、帧号、中文路径都处理好了；`cv2.VideoCapture` 和直接调 ffmpeg 读出来的颜色、帧号常常是错的
- 写出来的通用工具可以回流到引擎，说清用途和用法即可
