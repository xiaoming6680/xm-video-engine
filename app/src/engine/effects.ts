// 图层效果（AE 的效果面板）：一张纹理进、一张纹理出，按顺序叠成效果栈。不替画面做决定：每个效果默认什么都不改，
// 参数给多少就做多少；什么时候用、用多重由这支片定。图层系统（engine/layers.ts）的 effects、时间线效果条（engine.ts 的
// TimelineEntry.effects）都走这里，场景里也能直接用：
//
//   fx = new Fx();
//   fx.run(renderer, src.texture, out, [                         // src、out 是渲染目标（预乘 alpha、线性 HDR），尺寸一样
//     { type: 'directionalBlur', angle: 0, length: 300 },        // 横向拉丝
//     { type: 'gradientMap', stops: ['#580420', '#c1a1ad'] },    // 按亮度映射成两色
//   ]);
//   // 数组里的 null / false / undefined 跳过：[hit && { type: 'invert' }, …]
//
// 单位：长度都是逻辑像素（和场景排版一样，4K 输出自动跟着放大）；角度是度，0 = 向右，顺时针为正（y 向下，和 Compositor 一样）。
// 颜色写 CSS 颜色（'#e4001c'、'rgb(…)'、颜色名），按 sRGB 理解。
//
// 颜色类效果在显示空间算（和 AE 默认、Photoshop 一样：中灰是「看起来的中灰」），超过 1 的高光余量会截掉；
// 模糊、发光、曝光、位移类在线性空间算，HDR 余量保留（泛光照样吃得到）。
//
// 效果一览（每项后面是参数和默认值；没写默认值的必填）：
//   模糊
//     blur             radius（标准差，逻辑 px，和 CSS blur()、textanim 的 blur 一样）、axis 'both' | 'x' | 'y'
//     directionalBlur  angle 0、length（拖影总长）、side 'both' | 'back'（只往 angle 的反方向拖，像拖尾）
//     radialBlur       kind 'zoom'（缩放，amount = 半径方向抹开的比例 0–1）| 'spin'（旋转，amount = 度）、center 图层中心
//   颜色（显示空间）
//     gradientMap      stops：颜色数组（均匀分布）或 [位置 0–1, 颜色] 数组，最多 8 个；amount 1。按亮度查颜色（AE 的 Tint、
//                      三色调、Photoshop 的渐变映射都是它：两个颜色就是 Tint）
//     fill             color、opacity 1（保留 alpha，整层换成一个颜色）
//     levels           inBlack 0、inWhite 1、gamma 1、outBlack 0、outWhite 1（0–1）
//     hueSat           hue 0（度）、saturation 0（−1 全灰 … +1 加倍）、lightness 0（−1 … 1）
//     invert           amount 1
//     threshold        level 0.5、soft 0（过渡带宽，0–1）
//     posterize        levels（每通道几档）
//     exposure         stops（线性 × 2^stops：+2 = 亮 4 倍，冲白、过曝帧用；HDR 保留）
//     overexpose       amount 1（0–1）：过曝发白，中间调提亮、高光推到纯白，黑的不动（显示空间里和自己滤色一次；exposure 是整体乘亮）
//     desaturate       amount 1（0–1）、tint '#fff'（灰里带一点冷暖）：按亮度压成灰，在线性空间算、HDR 保留（hueSat 的 −1 按色相环算，
//                      黄会变暗、红会变亮，而且截掉高光；镜头里先灰后彩用这个）
//   风格化
//     mosaic           size（块边长，px，或 [w, h]）
//     wash             color、at 0.5（盖住了多少：0 没有、1 整屏）、angle 0（从哪边推过来，方向同 linearWipe）、mode 'difference'（差值：黑变成
//                      这个颜色，白变成它的补色）| 'screen'（滤色：只加亮）、feather 75（边的软硬 px）、wave 50（边弯多少 px）、width 0（给了就是一条
//                      这么宽的带子，不是整半边）、amount 1：一块软边的单色扫过画面，只停一两帧，比整屏闪白有意思
//     glow             threshold 0.6（显示空间亮度）、radius 20、intensity 1、color（给了就把光染成这个颜色）、
//                      deep false（true = 一圈紧的核心加几层越来越宽、越来越淡的光，拖得远，像 Deep Glow）
//     halftone         size 8（网点间距 px）、angle 45、ink（不给 = 用原图颜色）、paper（不给 = 透明）、shape 'dot' | 'line'
//     noise            amount 0.1、seed 0（每帧换 seed 才会闪）、mono true、size 1（颗粒 px）
//   扭曲
//     transform        position [dx, dy]、scale（数或 [sx, sy]）、rotation（度）、anchor（默认中心）、opacity、edge（AE 的「变换」效果：
//                      在效果栈里挪内容，不动图层本身。一帧的震屏、冲一下、整幅错位都用它；效果条里就是整幅画面在动）
//     offset           shift [dx, dy]（内容平移，出去的从另一边绕回来：无缝滚动）
//     tile             extend（往外补多少 px）、mode 'mirror' | 'wrap' | 'clamp'（AE 的 Motion Tile：图层四周补出内容，甩镜不露边）
//     displace         amount 20、size 200（噪声尺度 px）、evolution 0（换它让形状流动）、seed 0、octaves 2（湍流置换）
//     wave             amplitude 10、wavelength 120、angle 0（波前进方向；位移垂直于它）、phase 0（周期数，0–1 一圈）
//     blockGlitch      amount 40（块最大横移 px）、block [0, 24]（块宽高，宽 0 = 整行）、density 0.3、seed 0、rgb 0（块里的色分离 px）
//     rgbSplit         offset [6, 0]（红 +offset、蓝 −offset、绿不动）：整幅错开一样多
//     radialSplit      amount（px：四角处红、蓝各错开多少；负数红蓝对调）、power 1（1 = 离中心越远错得越多，匀速；2 = 只在靠边处明显）、center：
//                      镜头的色差，画面和字可以各给各的量
//     tear             amount 1（0–1，整体力度）、fine [16, 12]（细的一档：几 px 高一条、最多横移几 px）、squash true（每条压成同一行再错开，
//                      竖着看是拉丝；false = 只错开）、coarse [92, 24]（偶尔有大条错得更多）、density 0.4（大条里多少被推开）、band 105（一段一段地
//                      撕，一段大约多高；0 = 整幅都撕）、seed 0（换一个就换一种花纹，每秒换 24 次比每帧换像真的）、rgb 0（撕开的地方红蓝再错开
//                      几 px）：扫描线撕裂。大块横移（细条 5 px、大条推开一百多 px）就写 fine [5, 7]、squash false、coarse [42, 124]
//   图层样式
//     dropShadow       color '#000'、opacity 1、offset [6, 6]、softness 0（0 = 硬边投影）、only false（只留影子）
//     stroke           color、width 4、position 'outside' | 'center' | 'inside'、opacity 1（沿 alpha 描边）
//   揭示
//     reveal           map（engine/arrival.ts 的 ArrivalMap：每个像素什么时候到，秒；或一张 R 通道存秒数的浮点纹理）、t（现在是第几秒，
//                      和 map 同一个钟）、soft 0（到了之后多少秒从透明变满，0 = 硬边）、invert false（反过来：到点的像素消失，擦掉、
//                      收回）、front（颜色：刚到的那一圈染成它，墨迹的湿边、光的前沿；不给 = 不染）、frontTime 0.1（那一圈多宽，秒）。
//                      map 按图层内容的范围铺满（和 padding 无关），取到范围外按最近的边算
//
//   下面这些（扭曲、转场、调色、图层样式、光）的点（center、position）都按图层像素给，不给 = 图层内容的中心；图层加了留边时
//   自动跟着挪（shiftEffect）。「图层内容」= 图层的 size 那块，不含为效果留的边；时间线效果条、调整层上就是整幅画面。
//   扭曲（AE 的 Distort）
//     bulge            amount（0.5 ≈ 中心放大 2 倍，负数往里吸）、center、radius（默认内容短边的一半；[rx, ry] 是椭圆）
//     spherize         amount 1（−1…1，负数往里收）、center、radius：球面化，边缘硬，像透过玻璃球
//     twirl            angle（度，顺时针为正，中心转得最多）、center、radius
//     ripple           amplitude 10、wavelength 60、phase 0（周期数，一直加 = 波往外走）、center、radius 0（0 = 整层都有，给了就往外衰减到 0）
//     polar            kind 'toPolar'（横向变角度、纵向变半径，顶边收到中心：直线卷成环）| 'toRect'（反过来）、amount 1（0–1 插值）。
//                      非正方形的图层是椭圆（和 AE 一样），要正圆就放在正方形的图层里
//     bend             amount（px，中间相对两头被推多远）、angle 90（推的方向；90 = 往下，中间下垂）：整层弯成弧
//     lensDistort      amount（> 0 桶形 / 鱼眼，< 0 枕形，约 −0.33…1）、center。边角会露空：配 edge 'clamp' / 'mirror' 或放大一点
//     meshWarp         grid：行数组，每行是这一行各顶点的 [dx, dy]（px），至少 2 × 2，顶点均匀铺满内容；顶点之间平滑插值（AE 的 Mesh Warp）。
//                      偏移不大时准；全 0 = 原样
//     displacementMap  map（纹理：渲染目标、图片、画布）、x 'r'、y 'g'（各用哪个通道：'r' 'g' 'b' 'a' 'luma'）、amount 20（px 或 [x, y]）。
//                      中灰不动，白往正方向、黑往负方向推满 amount；map 铺满内容
//     puppet           pins：[{ at: 原位, to: 现在的位置 }]（AE 的操控点）、mesh 12（网格 px，越小越细越慢）、id（网格缓存名：
//                      图层内容的形状变了就换一个）、iterations 8。按 alpha 铺网格（分开的部分各自一块），尽量只转不拉伸
//                      （ARAP，engine/puppet.ts）；没钉子的那块不动
//     shatter          time（冲击后多少秒，≤ 0 完整）、pattern 'glass' | 'radial' | 'bricks' | 'squares' | 'triangles'、pieces 80、
//                      center（冲击点）、radius（这么远以外不碎；不给 = 全碎）、strength 900（px/s）、pop 0.4（往镜头飞的比例）、
//                      gravity 1500（px/s²，往下）、spin 360（度/秒）、front 0（裂纹传播速度 px/s，0 = 一起碎）、depth 6（厚度 px）、seed 0、
//                      perspective 1600、light 0.6、sideColor（侧面颜色；不给 = 本色压暗）、pad（碎片能飞出图层多远，默认图层长边的一半，
//                      最多 1200）。engine/shatter.ts
//   转场（AE 的 Transition；completion 0 = 完整、1 = 全没了，和 AE 一样）
//     linearWipe       completion、angle 0（擦的方向：0 = 从左往右擦掉）、feather 0（px）
//     radialWipe       completion、start −90（从 12 点开始）、direction 'cw' | 'ccw' | 'both'、center、feather 0（px）
//     irisWipe         completion、sides 0（0 = 圆，≥ 3 = 正多边形）、rotation −90（第一个角朝上）、center、feather 0、
//                      invert false（true = 中间先开洞往外扩）
//     venetianBlinds   completion、angle 0（条纹推进的方向）、width 40（px）、feather 0
//     blockDissolve    completion、block 16（px 或 [w, h]）、soft 0（0–1，块慢慢淡）、seed 0、coarse 0（0–1，掺进多少 3 倍大的块：有粗有细像颗粒）、
//                      angle（给了就从一边散到另一边，方向同 linearWipe：0 从左往右、−90 从下往上）、spread 0.6（方向占多少：0 全凭随机，
//                      1 一条线推过去）、keep 0（散掉的地方还留多少原图）。block 2、soft 0.25、coarse 0.45 就是噪点溶解
//     dotDissolve      completion（1 = 整幅都成了网点）、size 10（点距 px）、radius [0.1, 0.48]（最暗处、最亮处的点半径，占点距的比例：亮处点大）、
//                      soft 0.1（点边的软硬）、gain 1.45（点比原图亮多少倍）、keep 0.08（点底下留多少原图）、patch 270（一片一片地变，一片大约
//                      多大 px；0 = 整幅一起淡过去）、shrink 0（0–1，点再缩小到没有）、seed 0（换一个，先变的地方就换）、angle 0（网点的角度）
//     gradientWipe     completion、map（纹理；不给 = 用这一层自己的亮度）、soft 0、invert false：暗的先没
//     pageTurn         completion（0 平、1 整页翻走）或 fold（折线上的一点，CC Page Turn 的 Fold Position）、angle 45（往哪个方向翻起：
//                      45 = 右下角先起）、radius 60（卷曲半径 px）、back（背面纹理；不给 = backColor '#f4f1ea'）、backOpacity 1
//                      （< 1 透出正面）、shadow 0.5、light 0.6
//     cardWipe         completion、rows 6、columns 10、axis 'y'（绕竖轴翻）| 'x'、flip 1 | −1、angle 0（翻的先后方向）、width 0.5
//                      （同时在翻的范围）、random 0、seed、perspective 1600、jitter 0（翻时往镜头凸出 px）、back（背面纹理；不给 = 透明）、light 0.5
//   调色（显示空间）
//     curves           rgb、r、g、b、a：各一条 [[入, 出], …]（0–1），没给的通道不变；两端默认 [0, 0]、[1, 1]，点之间单调平滑（不过冲）；
//                      hdr false（true = 超过 1 的高光按比例留着，后面的泛光照样吃得到）。
//                      先按单通道再按 rgb 总曲线。S 形加对比：rgb: [[0.25, 0.18], [0.75, 0.82]]
//     colorBalance     shadows、midtones、highlights：各 [r, g, b]，−1…1（1 ≈ 那一段推 0.5）、preserveLuminosity false
//     brightnessContrast  brightness 0（加到显示值上，0.1 = 亮一成）、contrast 0（−1…1，以中灰为轴）
//     leaveColor       color、tolerance 0.06（色相差，0–0.5）、soft 0.04、amount 1：只留这个颜色，其余去色（灰的也去）
//   图层样式（按 alpha 算，默认值照 Photoshop 的图层样式）
//     innerShadow      color '#000'、opacity 0.75、offset [6, 6]、softness 0
//     innerGlow        color '#fff'、size 10（px，从边往里）、opacity 0.75
//     outerGlow        color '#fff'、size 20、opacity 0.75、spread 0（0–1，越大边越硬）
//     bevel            size 10、depth 1、light −135（光从哪来：−135 = 左上）、altitude 30（度）、highlight '#fff'、highlightOpacity 0.75、
//                      shadow '#000'、shadowOpacity 0.75：内斜面
//     gradientOverlay  stops（同 gradientMap）、angle 90（第一个颜色在哪头：90 = 上→下）、kind 'linear' | 'radial'、scale 1、opacity 1、
//                      mode 'normal' | 'multiply' | 'screen' | 'overlay'
//   抠像（AE 的 Keying / Matte；给素材层用，配 tools/roto.py 的蒙版、tools/track.py 的跟踪）
//     chromaKey        color '#00b140'（幕布颜色）、tolerance 0.3（色度差，相对幕布自身的色度：0 = 只抠正好这个色）、soft 0.2、
//                      despill 1（压掉边上和反光里的幕布色）、clipBlack 0 / clipWhite 1（蒙版的黑白点，收紧半透明）
//     lumaKey          level 0.1、soft 0.1、invert false：暗的变透明（黑底的火、光效素材）；invert 让亮的透明
//     matteChoke       amount（px，> 0 往里收、< 0 往外扩）、soft 0（px，边软）：收紧或放松 alpha 的边（AE 的 Simple Choker）
//   光（叠加的光，透明处也会亮；光晕、漏光铺满这层的范围，所以一般放在调整层或时间线效果条上）
//     lightRays        center（光源）、length 0.3（0–0.9，往外拖多远）、intensity 1、threshold 0（只让亮过它的地方出光）、color（染色）：
//                      CC Light Rays / Shine。光会拖出图层外，留边按图层尺寸自动给
//     lensFlare        position（光源，必填）、brightness 1、color '#ffd8a8'、size 1（相对内容对角线）、center（光轴中心，鬼影沿光源→中心排）、
//                      streak 0.5（横向变形光条）、rays 6（星芒条数，0 = 不要）、ghosts 1（鬼影和光环的强度）
//     lightLeak        colors（同 stops，默认橙粉黄）、amount 1、evolution 0（一直加 = 光斑流动）、seed 0、angle −30（光从哪边漏进来）、size 1
//   空气（镜头和画面之间那层东西；一般放在 post.picture、调整层、时间线效果条上。t 是秒，传 f.t 就行；大小按画面宽度走）
//     dust             t、amount 1、color '#fff0e6'、size 1、drift [6, -12]（px/秒，往哪飘）、lit 0（1 = 只有被照到的地方看得见）：三层浮尘
//                      加几颗虚焦的
//     flyDust          travel（镜头往前走到第几米，一直加）、speed 6（米/秒，决定拖多长）、amount 1、center（消失点）、focal 1200（px）、
//                      room [4.2, 2.7]（空间多宽多高，米）、color：往前冲时迎面飞来的尘
//     mist             t、amount 0.1、color '#fff'、from 90（从哪边漫过来：0 右、90 下、180 左、−90 上）、reach 0.6（漫进来多深，0–1）、
//                      cover 0（挡住后面多少）、size 1、drift [0.05, −0.03]：雾、烟、一侧的灯晕
//     gobo             t、amount 0.6、angle 35、size 1、dark '#80799a'、bright '#fff'：树影、窗影慢慢扫过
//     shade            angle 90（往哪边暗下去）、at 0（分界线离中心多远，±0.5 是上下边）、soft 0.25、amount 0.7、color '#000'：半边压暗
//     vignette         amount 0.4、center（最亮的地方）、bottom 0（底下两角再沉多少）：暗角
//     spectrum         spots：[{ at, angle 0, length 90, width, amount 1 }] 最多 8 个、amount 1：棱镜、碎玻璃甩出来的七彩光斑
//     lightBar         at（必填）、length 700、width 28、angle 5、amount 1、color：甩镜时跟着走的一道白热光条
//     rush             amount（0–0.95，往外拖多长）、center（消失点）、spin 0（度，边冲边转）、split 0.14（红蓝拖得差多少）：往前冲的拖影，
//                      亮处拖得长、边上出彩（radialBlur 是均匀糊开，没有这股劲）
//     splatter         seed 0（换一张）、density 0.5、kind 'dots' | 'dry'（干笔触，多靠两边）、color '#fff'、amount 1：溅上来的点子，每两三帧换一张
//     crack            center（撞击点）、amount 1（0–1 裂开的过程）、seed 0：玻璃裂纹，碎片错开一点、裂口发亮（整块碎掉飞散用 shatter）
//   自己写
//     custom           frag：定义 vec4 effect(vec2 uv, vec2 p)（uv 0–1，p 逻辑 px、y 向下），用 samp(uv) 取原图（预乘线性）；
//                      uniforms：{ 名字: 数 | [2–4 个数] | 纹理 }，自动声明
//   时间类效果（Posterize Time、Echo）属于图层：layers.ts 的 fps、echo。
//
// 边缘：取到图层外面时默认是透明（edge 'none'）；整幅画面的调整（时间线效果条、调整层）默认 'clamp'（重复边缘像素，AE 的
// 「重复边缘像素」），所以整幅模糊不会把四边糊黑。run() 的 o.edge 可改；offset 自己固定绕回，tile 按自己的 mode。
//
// 性能：每个效果一到几个全屏 pass；临时渲染目标按尺寸复用（Fx 自己的池）。模糊按半径自动选步长，大半径不会变慢很多。
//
// 这个文件是说明、类型和留边；着色器和参数怎么用在 engine/effects/：run.ts 是执行器 Fx，core.ts 是共用的 GLSL，其余一类一个文件。
import type * as THREE from 'three';
import type { ArrivalMap } from './arrival';
import type { PuppetPin } from './puppet';
import type { ShatterPattern } from './shatter';

export { Fx } from './effects/run';
export { curveTable } from './effects/color';

export type V2 = [number, number];
type V3 = [number, number, number];
type Col = string;
/** Gradient stops: colours spread evenly, or [position 0–1, colour] pairs (at most 8). */
export type Stops = readonly (Col | readonly [number, Col])[];
/** A curve: [in, out] points, 0–1 (display values). The ends default to [0, 0] and [1, 1]. */
export type Curve = readonly (readonly [number, number])[];
/** Which part of a map pixel drives the effect. */
export type Chan = 'r' | 'g' | 'b' | 'a' | 'luma';

/** spectrum 的一道光斑。 */
export interface Spot { at: V2; angle?: number; length?: number; width?: number; amount?: number }

export type Effect =
  | { type: 'blur'; radius: number; axis?: 'both' | 'x' | 'y' }
  | { type: 'directionalBlur'; angle?: number; length: number; side?: 'both' | 'back' }
  | { type: 'radialBlur'; kind?: 'zoom' | 'spin'; amount: number; center?: V2 }
  | { type: 'gradientMap'; stops: readonly (Col | readonly [number, Col])[]; amount?: number }
  | { type: 'fill'; color: Col; opacity?: number }
  | { type: 'levels'; inBlack?: number; inWhite?: number; gamma?: number; outBlack?: number; outWhite?: number }
  | { type: 'hueSat'; hue?: number; saturation?: number; lightness?: number }
  | { type: 'invert'; amount?: number }
  | { type: 'threshold'; level?: number; soft?: number }
  | { type: 'posterize'; levels: number }
  | { type: 'exposure'; stops: number }
  | { type: 'overexpose'; amount?: number }
  | { type: 'desaturate'; amount?: number; tint?: Col }
  | { type: 'mosaic'; size: number | V2 }
  | { type: 'wash'; color: Col; at?: number; angle?: number; mode?: 'difference' | 'screen'; feather?: number; wave?: number; width?: number; amount?: number }
  | { type: 'glow'; threshold?: number; radius?: number; intensity?: number; color?: Col; deep?: boolean }
  | { type: 'halftone'; size?: number; angle?: number; ink?: Col; paper?: Col; shape?: 'dot' | 'line' }
  | { type: 'noise'; amount?: number; seed?: number; mono?: boolean; size?: number }
  | { type: 'transform'; position?: V2; scale?: number | V2; rotation?: number; anchor?: V2; opacity?: number; edge?: Edge }
  | { type: 'offset'; shift: V2 }
  | { type: 'tile'; extend: number; mode?: 'mirror' | 'wrap' | 'clamp' }
  | { type: 'displace'; amount?: number; size?: number; evolution?: number; seed?: number; octaves?: number }
  | { type: 'wave'; amplitude?: number; wavelength?: number; angle?: number; phase?: number }
  | { type: 'blockGlitch'; amount?: number; block?: V2; density?: number; seed?: number; rgb?: number }
  | { type: 'rgbSplit'; offset?: V2 }
  | { type: 'radialSplit'; amount: number; power?: number; center?: V2 }
  | { type: 'tear'; amount?: number; fine?: V2; squash?: boolean; coarse?: V2; density?: number; band?: number; seed?: number; rgb?: number }
  | { type: 'dropShadow'; color?: Col; opacity?: number; offset?: V2; softness?: number; only?: boolean }
  | { type: 'stroke'; color: Col; width?: number; position?: 'outside' | 'center' | 'inside'; opacity?: number }
  | { type: 'reveal'; map: ArrivalMap | THREE.Texture; t: number; soft?: number; invert?: boolean; front?: Col; frontTime?: number }
  // distort
  | { type: 'bulge'; amount: number; center?: V2; radius?: number | V2 }
  | { type: 'spherize'; amount?: number; center?: V2; radius?: number }
  | { type: 'twirl'; angle: number; center?: V2; radius?: number }
  | { type: 'ripple'; amplitude?: number; wavelength?: number; phase?: number; center?: V2; radius?: number }
  | { type: 'polar'; kind?: 'toPolar' | 'toRect'; amount?: number }
  | { type: 'bend'; amount: number; angle?: number }
  // air
  | { type: 'dust'; t: number; amount?: number; color?: Col; size?: number; drift?: V2; lit?: number }
  | { type: 'flyDust'; travel: number; speed?: number; amount?: number; center?: V2; focal?: number; room?: V2; color?: Col }
  | { type: 'mist'; t: number; amount?: number; color?: Col; from?: number; reach?: number; cover?: number; size?: number; drift?: V2 }
  | { type: 'gobo'; t: number; amount?: number; angle?: number; size?: number; dark?: Col; bright?: Col }
  | { type: 'shade'; angle?: number; at?: number; soft?: number; amount?: number; color?: Col }
  | { type: 'vignette'; amount?: number; center?: V2; bottom?: number }
  | { type: 'spectrum'; spots: readonly Spot[]; amount?: number }
  | { type: 'lightBar'; at: V2; length?: number; width?: number; angle?: number; amount?: number; color?: Col }
  | { type: 'rush'; amount: number; center?: V2; spin?: number; split?: number }
  | { type: 'splatter'; seed?: number; density?: number; kind?: 'dots' | 'dry'; color?: Col; amount?: number }
  | { type: 'crack'; center?: V2; amount?: number; seed?: number }
  | { type: 'lensDistort'; amount: number; center?: V2 }
  | { type: 'meshWarp'; grid: readonly (readonly V2[])[] }
  | { type: 'displacementMap'; map: THREE.Texture; x?: Chan; y?: Chan; amount?: number | V2 }
  | { type: 'puppet'; pins: readonly PuppetPin[]; mesh?: number; id?: string; iterations?: number }
  | { type: 'shatter'; time: number; pattern?: ShatterPattern; pieces?: number; center?: V2; radius?: number; strength?: number; pop?: number; gravity?: number; spin?: number; front?: number; depth?: number; seed?: number; perspective?: number; light?: number; sideColor?: Col; pad?: number }
  // transitions (completion 0 = all there, 1 = gone, like AE)
  | { type: 'linearWipe'; completion: number; angle?: number; feather?: number }
  | { type: 'radialWipe'; completion: number; start?: number; center?: V2; direction?: 'cw' | 'ccw' | 'both'; feather?: number }
  | { type: 'irisWipe'; completion: number; center?: V2; sides?: number; rotation?: number; feather?: number; invert?: boolean }
  | { type: 'venetianBlinds'; completion: number; angle?: number; width?: number; feather?: number }
  | { type: 'blockDissolve'; completion: number; block?: number | V2; soft?: number; seed?: number; coarse?: number; angle?: number; spread?: number; keep?: number }
  | { type: 'dotDissolve'; completion: number; size?: number; radius?: V2; soft?: number; gain?: number; keep?: number; patch?: number; shrink?: number; seed?: number; angle?: number }
  | { type: 'gradientWipe'; completion: number; map?: THREE.Texture; soft?: number; invert?: boolean }
  | { type: 'pageTurn'; completion?: number; fold?: V2; angle?: number; radius?: number; back?: THREE.Texture; backColor?: Col; backOpacity?: number; shadow?: number; light?: number }
  | { type: 'cardWipe'; completion: number; rows?: number; columns?: number; axis?: 'x' | 'y'; flip?: 1 | -1; angle?: number; width?: number; random?: number; seed?: number; perspective?: number; jitter?: number; back?: THREE.Texture; light?: number }
  // colour
  | { type: 'curves'; rgb?: Curve; r?: Curve; g?: Curve; b?: Curve; a?: Curve; hdr?: boolean }
  | { type: 'colorBalance'; shadows?: V3; midtones?: V3; highlights?: V3; preserveLuminosity?: boolean }
  | { type: 'brightnessContrast'; brightness?: number; contrast?: number }
  | { type: 'leaveColor'; color: Col; tolerance?: number; soft?: number; amount?: number }
  // layer styles
  | { type: 'innerShadow'; color?: Col; opacity?: number; offset?: V2; softness?: number }
  | { type: 'innerGlow'; color?: Col; size?: number; opacity?: number }
  | { type: 'outerGlow'; color?: Col; size?: number; opacity?: number; spread?: number }
  | { type: 'bevel'; size?: number; depth?: number; light?: number; altitude?: number; highlight?: Col; highlightOpacity?: number; shadow?: Col; shadowOpacity?: number }
  | { type: 'gradientOverlay'; stops: Stops; angle?: number; kind?: 'linear' | 'radial'; scale?: number; opacity?: number; mode?: 'normal' | 'multiply' | 'screen' | 'overlay' }
  // keying
  | { type: 'chromaKey'; color?: Col; tolerance?: number; soft?: number; despill?: number; clipBlack?: number; clipWhite?: number }
  | { type: 'lumaKey'; level?: number; soft?: number; invert?: boolean }
  | { type: 'matteChoke'; amount: number; soft?: number }
  // light
  | { type: 'lightRays'; center?: V2; length?: number; intensity?: number; threshold?: number; color?: Col }
  | { type: 'lensFlare'; position: V2; brightness?: number; color?: Col; size?: number; center?: V2; streak?: number; rays?: number; ghosts?: number }
  | { type: 'lightLeak'; colors?: Stops; amount?: number; evolution?: number; seed?: number; angle?: number; size?: number }
  | { type: 'custom'; frag: string; uniforms?: Record<string, number | readonly number[] | THREE.Texture> };

/** An effect list as scenes write it: falsy entries are skipped. */
export type EffectList = readonly (Effect | null | false | undefined | 0 | '')[];

export type Edge = 'none' | 'clamp' | 'wrap' | 'mirror';

/**
 * How far (logical px) an effect can move content outside its input: the padding a layer needs not to clip it.
 * `size`: the layer's content size, for the effects whose reach scales with it (light rays, lens distortion).
 */
export function effectPad(e: Effect, size?: readonly [number, number]): number {
  const half = size ? Math.hypot(size[0], size[1]) / 2 : 0;
  switch (e.type) {
    case 'blur': return 3 * Math.max(0, e.radius);
    case 'directionalBlur': return (e.side === 'back' ? 1 : 0.5) * Math.abs(e.length);
    case 'glow': return 3 * (e.radius ?? 20);
    case 'outerGlow': return 1.5 * Math.max(0, e.size ?? 20);
    case 'matteChoke': return Math.max(0, -e.amount) + Math.max(0, e.soft ?? 0);
    case 'ripple': return Math.abs(e.amplitude ?? 10);
    case 'bend': return Math.abs(e.amount);
    case 'meshWarp': return Math.max(0, ...e.grid.flat().map((v) => Math.hypot(v[0], v[1])));
    case 'displacementMap': { const a = e.amount ?? 20; return typeof a === 'number' ? Math.abs(a) * Math.SQRT2 : Math.hypot(a[0], a[1]); }
    case 'lensDistort': return e.amount < 0 ? half * Math.min(1, -e.amount) : 0;
    case 'lightRays': { const L = Math.min(0.9, Math.max(0, e.length ?? 0.3)); return half * Math.min(2, L / (1 - L)); }
    case 'puppet': return Math.max(0, ...e.pins.map((p) => Math.hypot(p.to[0] - p.at[0], p.to[1] - p.at[1]))) + 2 * (e.mesh ?? 12);
    case 'shatter': return e.pad ?? (size ? Math.min(1200, 0.5 * Math.max(size[0], size[1])) : 600);
    case 'dropShadow': return Math.hypot(...(e.offset ?? [6, 6])) + 3 * (e.softness ?? 0);
    case 'stroke': return e.position === 'inside' ? 0 : (e.position === 'center' ? 0.5 : 1) * (e.width ?? 4);
    case 'displace': return Math.abs(e.amount ?? 20);
    case 'wave': return Math.abs(e.amplitude ?? 10);
    case 'blockGlitch': return Math.abs(e.amount ?? 40) + Math.abs(e.rgb ?? 0);
    case 'rgbSplit': return Math.hypot(...(e.offset ?? [6, 0]));
    case 'radialSplit': return Math.abs(e.amount);
    case 'tear': return Math.abs(e.amount ?? 1) * ((e.fine?.[1] ?? 12) + (e.coarse?.[1] ?? 24) + Math.abs(e.rgb ?? 0));
    case 'tile': return Math.max(0, e.extend);
    case 'transform': return Math.hypot(...(e.position ?? [0, 0]));
    default: return 0;
  }
}

// the params that are points in layer px (transform.position is an offset, not a point)
const POINTS: Partial<Record<Effect['type'], readonly string[]>> = {
  radialBlur: ['center'], transform: ['anchor'], bulge: ['center'], spherize: ['center'], twirl: ['center'], ripple: ['center'],
  lensDistort: ['center'], radialSplit: ['center'], radialWipe: ['center'], irisWipe: ['center'], lightRays: ['center'], lensFlare: ['position', 'center'], pageTurn: ['fold'], shatter: ['center'],
  flyDust: ['center'], vignette: ['center'], lightBar: ['at'], rush: ['center'], crack: ['center'],
};
/** The effect with its points moved by (dx, dy): what a layer does when it pads its content into a bigger buffer. */
export function shiftEffect(e: Effect, dx: number, dy: number): Effect {
  if (e.type === 'spectrum') return { ...e, spots: e.spots.map((s) => ({ ...s, at: [s.at[0] + dx, s.at[1] + dy] as V2 })) };
  if (e.type === 'puppet') return { ...e, pins: e.pins.map((p) => ({ at: [p.at[0] + dx, p.at[1] + dy] as V2, to: [p.to[0] + dx, p.to[1] + dy] as V2 })) };
  const ks = POINTS[e.type];
  if (!ks) return e;
  const o: Record<string, unknown> = { ...e };
  for (const k of ks) { const p = o[k] as V2 | undefined; if (p) o[k] = [p[0] + dx, p[1] + dy]; }
  return o as Effect;
}
