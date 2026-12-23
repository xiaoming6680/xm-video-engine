# 能力地图

给 Agent 查的：想要某种效果该用什么、怎么少返工。人想知道每一步怎么说，看[做片指南](做片指南.md)。

命令都在项目根目录敲。`python mv.py` 列出全部命令，`python mv.py next` 说走到哪一步，`python mv.py api` 列出全部模块。没包进总命令的脚本用 `python <引擎>/tools/x.py`，用法在文件开头，也能 `mv.py api x` 查。

## 做画面，按这个顺序选

1. **镜头表**：大多数镜头写一行就够，光、空气、成像、运动模糊都配好了。[镜头表](镜头表.md)
2. **三维镜头**：镜头要真的动、要真实材质的景，用 Blender 渲成序列帧，放进镜头表的 `back`。[三维镜头](三维镜头.md)
3. **自己写场景**：满屏的字、图形动画、界面、粒子拼形状。[自己写场景](场景渲染.md)、[图层和动作](图层和动作.md)
4. **完全在外面画**：Python、AE、别的渲染器都行，写一个 `frame(t)` 返回画面，`tools/export_frames.py` 管分块、续渲、编码、配音；已经有序列帧的用 `tools/frames_to_video.py`

程序搭的方块、实体摆成的硬 3D 很容易显得假。要纵深先用几层图前后错开，要真 3D 就用 Blender 渲。

## 开工引导：和人一步步确认

人常常只给一首歌和一句“做个 MV”。一口气猜完整片再被推翻，前面做的都白做；一次抛一长串问题，人也答不准。所以每一步只确认一两件事，给人看具体的东西（选项、参考片、一两张静帧、一小段），人点头了再往下。已经说清楚的不问；人说“你定”就自己定，但做完仍然给人看一眼。

第一条回复先贴流程表（`python mv.py flow`），让人知道一共几步、每步看到什么、要做什么。之后每走完一步贴一行进度。

要问的，按这个顺序，一次一两件：

1. **目标**：先出个样子 / 正常发布 / 商业级、冲奖。人可以混着要（“整体正常，副歌冲奖”）
2. **歌和范围**：用歌的哪一段、横屏还是竖屏、发哪里
3. **方向谁来定**：人定大方向和想要的几幕，你照着做；或者全交给你，你出两三个方向让人挑
4. **大方向**：一句话的概念，加一两支参考片（`mv.py film target add 参考.mp4`）
5. **几幕**：每幕一两句：画面里有什么、发生什么、落在歌的哪段
6. **素材和交付物**：角色、Logo、文案、封面、竖版、字幕，用到时再问

回答连同原话、日期记进项目的 `docs/TREATMENT.md`。会话压缩后读文件，不再问一遍。人给了分数目标或时间、花费上限也记进去；分数只是参考，最后是人认可才算数。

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

## 少返工的做法

- **能跑脚本的不要自己写**：听歌、导出、对齐偏移、拼连播、量响度和卡点，都用下面的现成工具
- **改完就看**：`mv.py look <秒>`，几秒一轮；常驻预览会自动在后台开，不用管它
- **只渲改动的部分**：`mv.py render --from 秒 --to 秒`；改一处就只重渲那一段
- **认可的就锁住**：`film lock` 之后不再碰，省掉“改坏了再改回来”
- **样片和成片用同一个帧率**：给人看的样片也按 60 帧出，不为了渲得快降到 30。降到 30 帧后，一两帧的闪、每秒十几刀的快切、拖影都和成片不一样（30 帧一帧约 33 ms，比这短的刀会被吞掉或挤到一起），人按样片给的意见会对不上成片。30 帧只留给 `beatcheck`、`animatic` 这类只对节拍、对分镜的确认片。要省时间就只渲改动的段落
- **说帧数要逐帧看过**：联系表、抽帧条用来通览；说某样东西停几帧、怎么到位、按什么步长动，要逐帧看过或量过，隔帧取样会凭空造出节奏和时长

## 流程工具

### 开工

| 想做 | 用 |
|---|---|
| 建项目 | `mv.py new <目录> --song 歌.flac`。要改分析脚本、工具本身时再用 `tools/new_project.py <目录> analysis tools` 复制进来 |
| 分析歌：节拍、段落、鼓点、逐词歌词（中文、日文、韩文、英文） | `mv.py song`，见[音乐分析](音乐分析.md) |
| **听歌确认**：先给人听一遍，拍子、强拍、段落、歌词时间对不对 | `mv.py listen` 打开网页：放歌叠节拍声，识别到的每一类声音、各轨响度、段落、歌词在一条时间轴上，能单独听一轨；不对的人当场改，确认后自动写进 `data/song_config.json`、按需重跑分析。人不在这台电脑前就 `listen --film` 渲成视频发过去。中途变速的歌手动写 `first_downbeat`、`tempo_map`（`mv.py api tempo_map`） |
| 拆参考片：镜头、切点、每一拍在动什么 | `tools/ref.py shots`、`cuts`、`beats`，见[复刻配方](复刻配方.md) |

### 素材

图、视频、声音写在 `assets/prompts.json`，`mv.py gen` 批量出。**哪家的生图都行**：设了哪家的密钥就用哪家，装了 Codex 用 Codex，都没有就打印一份待生成清单，由你用自带的生图工具出到指定路径，再敲一遍验收。换家、换型号、加一家写 `assets/gen.json`；`mv.py gen --providers` 看有哪些、差什么。收费的先问人。

| 想做 | 用 |
|---|---|
| 纯色底抠成透明，去掉边上的底色，补抗锯齿 | `tools/assets/key.py`（`mv.py gen` 会自动调） |
| 普通照片抠主体；拆层补后景 | `tools/assets/cutout.py`、`layers.py`，模型怎么选见[模型选型](模型选型.md) |
| 实拍、视频素材抽帧 | `tools/footage.py`，写进镜头表的 `back` 或图层的 `footage` |
| 贴纸、剪报、撕边 | `tools/assets/props.py`、`collage.py` |

### 审片和版本

`mv.py review` 收一版、开审片页、等人提交、打印意见，一条命令做完。其余的在 `mv.py film …`（全部用法见 `mv.py api film`）。

| 想做 | 用 |
|---|---|
| 给人看一版，拿到意见 | `review [视频] --note 改了什么`（放后台；自己测试时网址加 `?mute`）。旧版都留着，自动比出哪里改了、有没有动到认可的段落 |
| 改完说清楚每条怎么改的，请人验收 | `review 新版 --fix c3="标题晚 0.3 秒进"`，人只看改过的地方 |
| 再读一遍意见 | `film feedback` |
| 定方向：几支样片、几张图摆给人选 | `film target add 文件 --note 一句话`，再 `review` |
| 动手前先把理解写给人确认 | `film say 段号 "我打算……"` |
| 收错了：改偏移或备注、拿掉 | `film edit 版本 --offset 秒`、`film drop 版本` |
| 几个子代理并行做同一段的不同方向 | 各写各的场景文件，`render.ts video --query swap=<条目>:<场景> --from 段起 --to 段止` 渲，`film add` 收 |
| 拼一条带声音的连播；整理成拼合表；找回某一版的代码 | `film assemble`、`film plan`、`film restore 版本` |

### 声音

| 想做 | 用 |
|---|---|
| 给成片换上原曲，只压峰值、不动响度 | `mv.py deliver`（`tools/master_audio.py`） |
| 给成片叠音效、给没有歌的片子做配乐 | `tools/audio/`（[说明](../tools/audio/README.md)）；场景的 `cues()` 里写 `sfx: 'hit'`，`render.ts cues` 导出后 `sfx_mix.py --cues` 自动对齐 |
| 克隆音色读旁白 | `tts/`（[配音](配音.md)） |

### 检查和交付

| 想做 | 用 |
|---|---|
| 改完一处看一眼：关键几帧拼成一张，加文字结论 | `mv.py look 12.5`、`mv.py look 10:14` |
| 交付自检：黑帧、出错帧、逐次闪光、音画偏移、爆音、卡点 | `mv.py check`，见[检查和评审](检查和评审.md) |
| 看动作：长曝光、抽帧条、关键帧曲线 | `tools/qa/review.py onion` / `strip`，`render.ts curves` |
| 照着参考片复刻：哪里不一样 | `tools/ref.py sweep` 找差，`pair` 放大看 |
| 封面：从静帧裁、排标题 | `tools/cover_title.py`，或按这支片自己设计 |
| 几个渲染共用一张显卡：排队 | 出片时自动排；别的命令用 `tools/gpu_lock.py run --who 说明 -- 命令…` |

## 什么效果用什么技术

| 想要的效果 | 技术 | 引擎里现成的 |
|---|---|---|
| 人物、道具站进场景，光对得上 | 抠好的立绘按场景的灯重新打光 | 镜头表的 `subject`（`engine/actor.ts`） |
| 整片像一支镜头拍的 | 画面和字分两路，成像一帧做一次 | 镜头表的 `mood`、`look`（`engine/moods.ts`、`develop.ts`） |
| 尘、雾、光斑、漏光、暗角 | 空气类效果 | `mood` 自带；单独加看 `api effects` 的「空气」一节 |
| 歌词、片名、字的动画 | Canvas 2D 逐字画 | 镜头表的 `words`；规律先读[文字动法](文字动法.md) |
| 卡片、UI、MG | Canvas 2D、HTML/CSS、SVG | `engine/layers.ts` 的 `Comp`、`engine/shape.ts` |
| 描边生长、路径动画、Logo、图标 | SVG / Canvas 路径 | `engine/shape.ts`、`engine/arrival.ts` + 效果 `reveal` |
| 手绘、像素、拼贴、逐张换画 | Canvas 2D、低帧率步进 | `engine/swap.ts`、图层的 `fps`；效果库的 tegaki、paper |
| 发光、水面、折射、程序化后景、光线步进 | GLSL 着色器 | `FSPass`（`engine/gl.ts`）、`engine/backdrops.ts` |
| 轻量 3D、3D 字、导入模型 | three.js | `engine/world.ts`、`engine/space.ts`、`engine/model.ts` |
| 真实材质、光追、会动的后景和前景 | Blender 出序列帧 | [三维镜头](三维镜头.md)、`tools/blender/`（[说明](../tools/blender/README.md)） |
| 灯跟着音乐亮灭、换颜色，不重渲 | Blender 分灯光组渲，合成时调 | 镜头表 `back: (g) => g.plates(目录, 每组灯)`，示例 `?relight` |
| 照着参考画面定三维机位 | 拿形状已知的东西当标尺反解 | `tools/blender/camfit.py` |
| 跟踪、稳定、抠主体、变速补帧 | 光流 / 单应、SAM 2.1 | `tools/track.py`、`tools/roto.py`、`tools/retime.py`（有 CUDA 用 `retime_gpu.py`）；绿幕用效果 `chromaKey` |
| 3D 东西放进实拍（反求摄像机） | 运动恢复结构 | `tools/camtrack.py` → `engine/track.ts`，示例 `?camtrack` |
| 粒子：火花、雪、字散开 | three.js 点 | `engine/particles.ts` |
| CRT、VHS、故障、网点、印刷套色 | 后期着色器 | `engine/post.ts` 的参数，取值见[复刻配方](复刻配方.md) |
| 照着参考片复刻一个镜头 | 先看懂做法，再逐帧对照 | [复刻配方](复刻配方.md)、技能 `mv-refmatch` |
| 画面比参考灰、比参考亮 | 逐镜头对亮度分布 | `tools/ref.py tone --fit` → `app/src/grade.json` |
| 选字体、一个词混几种字 | 出对比图；按代号逐字挑 | `tools/font_sheet.py`；镜头表的 `face` |

## 手法 → 写法

按画面上看得见的事查：左边是发生了什么，右边是现成的写法。动手写之前先在这里找一眼，也可以 `python mv.py api 撕裂` 直接搜。效果写进镜头表的 `effects`、图层的 `effects` 或时间线效果条；示例在引擎的预览网址后面加参数看。

**换镜头**（镜头表直接写 `enter`、`leave`；自己写场景用 `engine/look.ts`，示例 `?look`）

| 画面上 | 写法 |
|---|---|
| 切过去闪一下：又亮又糊又褪色，各退各的 | `jumpFlash`；灰、彩一帧一帧交替用它的 `blink` |
| 从黑里亮起来，先灰后彩，由虚到实 | `develop`；重拍上更猛的用 `flare` |
| 切进来就过曝发白，几帧落回 | `blaze` |
| 走的时候散成噪点、散成网点、甩走、只剩高光、变黑 | `leave` 的 `'noise'`、`'dots'`、`'fling'`、`'gleam'`、`'black'` |
| 黑了一两帧，又灰着闪一下才真的没 | `leave` 的 `back` |
| 一块颜色扫过整屏，黑变红、白变青 | `clash`（效果 `wash`） |
| 换景时红、绿、蓝错开的重影 | 镜头表的 `ghost`，时间线条目的 `rgbTime` |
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

## 效果库

以前做过的效果放在 `app/src/library/`（[目录](../app/src/library/README.md)）：字符画、云海、体素、拼贴、手绘线、MG 动作、花字、液态、玻璃。新项目默认不带，想用就把文件复制过去。它们带着当时那支片的样子，不一定适合这支片。

![效果库里的九个例子：手绘火柴、纸片拼贴、一笔画、花字、液态字、玻璃、云海、体素字、贴纸拍落](images/effects.webp)

| 还有 | 在哪 |
|---|---|
| 漫画墨线和网点 | `tools/blender/toon.py` |
| 一支拼贴 PV 的逐帧手法拆解 | [手法拆解](手法拆解_BV1WS456JEXS.md) |
| 水彩、水墨、纸偶等没收进来的参考代码 | `third_party/`（`python <引擎>/tools/fetch_refs.py` 拉取） |

## 卡在技术上时：查论文和参考代码

卡在具体技术上、自己试了一两轮还不对时就查（比如水墨扩散、卡通描边、风格化后画面闪、布料液体、体积光）；定方向和审美靠参考片和人，不靠论文。

1. 先找带代码或演示的：有项目主页和视频的、arXiv 上带 GitHub 链接的、Shadertoy 上有人实现过的；能先看到效果，才知道值不值得读
2. 只读要用的部分：摘要 → 效果图 → 方法那一节，推导和实验对比跳过
3. 读完写四五行笔记进项目的 `TREATMENT.md`：解决什么、核心做法、关键参数、出处链接，下次不重读
4. 用论文的代码前看许可证：很多是非商用，本引擎是 GPL，不能随便拷进来
5. 做出来好用、又不替画面做决定的，可以收进引擎（[改引擎](改引擎.md)），写明出处

## 其他

- 自己写脚本要读视频里的帧时用 `tools/qa/frames.py`（`frame_at`、`iter_frames`、`decode`）：颜色矩阵、帧号、中文路径都处理好了；`cv2.VideoCapture` 和直接调 ffmpeg 读出来的颜色、帧号常常是错的
- 自测用的合成曲 `tools/make_test_song.py`；清晰度粗测 `tools/sharpness.py`；参考片建拍子网格 `tools/grid_song.py`；让 Gemini 看视频出文字分析 `tools/gemini_video.py`
