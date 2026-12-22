# 效果库

现成的特效、场景级部件、示例场景和 shaders 库。新项目默认不复制，想用就拿，也可以当参考代码读。
这是参考柜（见[能力地图](../../../docs/README.md)）：每样都带着原来的风格，不一定适合新片，也不一定比现写的好。合适就拿来改，不合适就自己写。
这一页是目录：每个模块一行，**用法、参数、注意事项在各文件开头的注释里**，挑中了再去读那个文件的开头。

- **怎么用**：把文件按原路径复制进项目的 `app/src/library/`（连同它 import 的库内文件，见文件开头），import 不用改：`import { … } from '../library/kit/clouds'`。示例场景复制到项目的 `app/src/library/scenes/`，时间线按名字载入
- **看效果**：基础引擎里开网址参数（入口 `demos.ts`），见下表「示例」列
- **几个容易做廉价的**：3D 纸片（`engine/paper.ts`）、图片拆层做视差（`engine/sprite.ts`）、代码搭的人物（MMD、自建模型），做不好容易显得假或像 PPT。纸片想要实物感可以用：影子随抬起高度变、拍落余振（`kit/tactile.ts`），整张拼贴用 `engine/paper.ts` 末尾的拼贴一节（`?paper`），镜头不在纸层之间穿行
- 示例场景是写来验证模块、看接线的，不是画面标准；`ref_*` 十段是照参考片做的练习，判断不如原片
- 单线书写字体（`engine/stroke.ts`）用前在场景 `init()` 里 `await loadStrokeFonts()`
- 动了 `kit/sfx*.ts`、`kit/edt.ts` 或 `vendor/shaders` 要跑 `cd app && bun scripts/sfx-test.ts`

## 3D

| 文件 | 做什么 | 示例 · 出处 |
|---|---|---|
| `engine/terrain.ts` | 低多边形地形、等高线梯田沙盘、水面 | — |
| `engine/voxel.ts` | 体素网格（MC 式 AO、组装 / 飞散动画、文字转体素） | `?voxel` |
| `engine/portal.ts` | 传送门转场：下一场透过物体上的洞出现 | — |
| `engine/shards.ts` | 玻璃碎裂转场：裂纹后碎片飞向镜头 | — |
| `engine/mmd/`、`engine/mmd/rig.ts` | MMD 模型加载器（MIT）；裙摆碰撞、走光检查 `thighView` | — |
| `kit/fpv.ts` | 贴地高速飞行相机、沿谷底找路线、环绕镜头 | — |
| `kit/dofline.ts` | 带景深的线：失焦变宽变暗、近处淡入、远处按距离和深度提示变暗，MAX 混合（接头不叠亮）；点可以开成光斑。和 `engine/lines.ts` 的区别：镜头贴着线冲过去时用 | `?ref=ekg` |
| `kit/smoke.ts` | 按视线方向取噪声的暗烟雾背景（镜头转，烟雾跟着世界转）：灰 → 暗红大色块 → 隧道（消失点暗洞、四周红光）→ 红光炸开 | `?ref=ekg` |
| `kit/dive.ts` | 侧视 → 转 90° 俯冲贴到线旁 → 一路指数加速的镜头；速度曲线积分成位置表 `integrate`，子帧求值也一致 | `?ref=ekg` |
| `kit/geo.ts` | 带顶点色的几何体合并、悬链线 | — |
| `kit/clouds.ts` | 体积云层（碎积云、银边、日落烧红云底、指定位置放云），每帧约 +7 ms | `?sky` |
| `kit/bokeh.ts` | 按深度的镜头虚化（光斑，比 kit3d 的 DofPass 便宜） | `?sky` |
| `kit/sunrays.ts` | 屏幕空间光束（只取天空亮像素，按角色遮挡） | `?sky` |
| `kit/motes.ts` | 空气光点，运动时拉成速度线 | `?sky` |
| `kit/npr.ts` | 3D 画成动画线稿（深度 / 法线断开处出线、平涂） | — |
| `kit/paint.ts` | Kuwahara 油画滤镜，拉到指定色带 | — |
| `kit/plate.ts` | Blender / AE 渲的序列帧当整个场景（`PlateScene`）；取帧、预取、相机 JSON 已挪进底座 `engine/plate.ts`，这里转发；Blender 端在 `tools/blender/` | `?plate`、`?plate=blender`；分灯光组的镜头 `?relight` |

## 2D 和图形

| 文件 | 做什么 | 示例 · 出处 |
|---|---|---|
| `engine/fx.ts` | 天空渐变、星芒、气流线、文字窗口、集中线、重新打光、水洼倒影 | — |
| `engine/sprite.ts` | 透明 PNG 精灵：弯曲网格（头发布料随风）、分层调色、2D 视差相机 | — |
| `engine/paper.ts` | 3D 纸片剧场；**拼贴**（文件末尾）：2D 拼贴舞台、12 fps 拍落、剪刀边、撕边、木偶、真半调；照片预处理 `tools/assets/collage.py` | `?paper` · 拼贴照 mg-styles-15 |
| `kit/tactile.ts` | 实物感：影子随抬起高度变、拍落余振；贴纸白边用 `props.py --edge` | `?tactile` · mg-styles-15 |
| `kit/tegaki.ts` | 手绘线：压力笔刷、噪声场沸腾、摄影表、填色错位、纸齿、特写补偿、smear 帧、手写字；速写墨线 `sketchLine`（逐张抖、笔压、转角出头、第二笔） | `?brush`、`?ref=typewarp` · 笔刷照 mg-styles-15，速写线 If The Sun Burns Out |
| `kit/anim.ts` | 转发到引擎核心的 `engine/anim.ts`（关键帧、AE 式缓动、弹簧、挤压、错峰、对数缩放、镜头领先 `lead`），旧的 import 照常能用 | `?mg`、`?ease` · 2026-10，MG 动作照 mg-styles-15 |
| `kit/morph.ts` | 形状变形（`Morph`、经圆的 `SlotMorph`）、路径动画、一笔画 `OneLine` | `?mg` · 2026-10 |
| `kit/svg.ts` | SVG 素材 → 形状（path、圆弧、transform、填色描边） | 2026-10 |
| `kit/rig.ts` | 象形小人：奔跑 / 走路循环、二十来个关键姿势、按年龄的身体比例 | 2026-10 |
| `kit/textfx.ts` | 环形字、路径字、贴纸字、叠层挤出字、裂纹字；综艺花字（五层字、单字弹出、砸入余振、爆炸框）；四角星芒 `sparkle` | `?caption` · 复刻配方，花字照 mg-styles-15 |
| `kit/typewarp.ts` | 海报字的变形和进出：像素拉丝 `streak`、长弯 + 宽带错位 `bendTear`（字仍读得出；细碎撕裂是反例）、进场 `arrive`（横拉竖压 → 停留放大 → 两张拉丝飞行 → 压扁落位） | `?ref=typewarp` · If The Sun Burns Out |
| `kit/termhud.ts` | 叙事 HUD（号牌、旁白框、监控面板、终端弹窗）；FUI（三档亮度、乱码解码、辉光黑晕字、重击关快门） | `?caption` · 复刻配方，FUI 照 mg-styles-15 |
| `kit/glyphs.ts` | 代码画的字形：拉宽的像素字（自动补齐行宽）、像素字、直线切角的哥特体、圆角宽体；`mix` 按代号给每个字挑字体 | `?textanim` |
| `kit/marks.ts` | 伴随字的小件：方框带斜纹进场、取景括号、引线、条形图、读数、短心电、条码、打叉小框、小字 | `?textanim` |
| `kit/lyrics-kit.ts` | 英文逐词 + 中文逐字的歌词排版、鼓点推镜 | — |
| `engine/ascii.ts` | 字符画（按亮度换字符，彩色 / 单色荧光） | `?ref=crash` · 复刻配方 |
| `kit/glyphfield.ts` | 字符粒子：几千个字在 3D 里飞散 / 汇聚 | `?ref=boot` · 复刻配方 |
| `engine/warp.ts` | 万花筒、无限缩放画框隧道、虹膜转场 | `?ref=kaleido`、`?ref=droste` · 复刻配方 |
| `kit/rhythm.ts` | 音游跑道（音符来自真实鼓点） | `?ref=rhythm` · 复刻配方 |
| `kit/pixelstage.ts` | 像素世界被 3D 相机拍（Hi-bit） | `?ref=stage` · bad-time-mv 手法 |
| `kit/liquid.ts` | 2.5D 液态：融球、拉丝、果冻字标，只适合正面机位 | `?liquid` · mg-styles-15 |
| `kit/glass.ts` | 玻璃拟态：极光背景、透视磨砂卡片、色散透镜、玻璃字 | `?glass` · mg-styles-15 |
| `kit/edt.ts` | 精确距离变换（覆盖图 → 有符号距离场），liquid 和 sfx-shape 共用 | — |

## shaders 库（200 个 WebGPU 效果）

shader-effects-inc/shaders（MIT）原样收在 `vendor/shaders`（补丁见那里的 `VENDOR.md`）。**接法和规矩**见 [sfx用法.md](sfx用法.md)，**组件清单**见 [sfx组件.md](sfx组件.md)。用了它的成片 `CREDITS` 写 shaders by Shader Effects, Inc.（MIT）。

| 文件 | 做什么 | 示例 |
|---|---|---|
| `kit/sfx.ts` | `Sfx`：图层列表（shaders.com 的 preset JSON）→ 引擎纹理（线性 HDR） | `?sfx=<组件名>`、`?sfx=showcase` |
| `kit/sfx-input.ts` | `EngineTexture`：引擎画面当图层喂进去 | — |
| `kit/sfx-shape.ts` | 文字 / 图片 / 画布 → SDF（镀铬字、玻璃字、3D 挤出字） | `?sfx=showcase` |
| `app/scripts/sfx-test.ts` | 全部组件和原库逐像素对照、确定性、扫描、耗时；`--catalog` 生成清单 | — |

## 参考和没收进来的

- **十段效果练习** `scenes/ref_*.ts`（`?ref=<名>`）：开机字符粒子、画框隧道、唱片、叠层字、音游、体素井、万花筒、崩溃关机、像素世界等，列表和对照方法见基础引擎 `docs/复刻配方.md` 第四、五节；看字符画、字符粒子、像素世界、音游怎么接线、取值多少
- **心电折线转螺旋隧道** `scenes/ref_ekg.ts`（`?ref=ekg`，6 秒）：侧视里折线按拍画出、红螺旋超车、背景转暗红，镜头转身俯冲贴轨、越冲越快、朝消失点放射模糊，红光一闪后黑场。后期全用引擎的：效果栈 `radialBlur`（中心跟着消失点）、`levels` 压黑、`hueSat`，post 的泛光、色差、暗角、遮幅。时间表按 24 帧计数（照参考逐帧量的），渲染帧率不受限
- **第三方参考**（仓库根目录 `third_party/`，代码用 `python tools/fetch_refs.py` 按固定提交拉）：水彩 / 水墨 / 厚涂笔刷和 43 种画风说明（lemo-opuscar）、纸偶骨骼和软体物理（papermotion）、手绘笔刷和角色 rig（claude-animation-skill）、写实浅水（clearwater）、p5.brush 手绘流程（ClaudeAnimationBase）、15 种 MG 风格样片（mg-styles-15）。用时按引擎写法改写，成片 `CREDITS` 注明来源
- **绑定了具体歌曲或角色的部件没收进来**（比如 pdoom-video 的 P(doom) 读数和图版场景）
