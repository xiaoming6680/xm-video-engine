# Blender 镜头

Blender 渲序列帧：可以直接成片（`tools/frames_to_video.py`），也可以当底板放进 app（`engine/plate.ts`）。什么时候该用、机位和灯怎么定、分灯光组怎么跟音乐，看[三维镜头](../../docs/三维镜头.md)；要交给别的 Agent 做，用[简报模板](简报模板.md)。用法在各文件开头：

| 文件 | 做什么 |
|---|---|
| `render.py` | 驱动：镜头表（shots 模块）→ 打关键帧 → 按歌曲帧号出 EXR / PNG、`cam.json`、`frames.json`，断点续渲。运动模糊、景深、透明底、深度雾、分灯光组都在镜头表里选；渲整段时自动占渲染锁 |
| `lib/` | 镜头表里用的函数，`import lib` 就全有：渲染设置、材质、几何、灯、环境光、相机、关键帧、缓动。每个文件管一样，目录在 `lib/__init__.py` 开头 |
| `shots_example.py` | 示例镜头 `drop`：软糖字母落在球阵上 |
| `shots_lights_example.py` | 分灯光组的示例镜头 `stage`，app 里用 `?relight` 看合成时调灯 |
| `camfit.py` | 由参考画面反解机位：给出标尺上几个点每帧在画面里的位置，算出镜头在哪、朝哪、焦距多少，再把线框叠回去核对（普通 Python） |
| `cam_project.py` | 按渲染的相机（`cam.json`）把 3D 点投到画面上：每帧的屏幕位置和视半径，`--check` 在序列帧上画绿圈核对（普通 Python） |
| `verify_frames.py` | 两组序列帧比对，抓连续渲染偶发的整段变黑（普通 Python） |
| `toon.py`、`shots_toon_example.py` | 漫画墨线和网点、粗字块，可选 |
| `demo_model.py` | 示例 GLB（带骨骼的弯柱 + 发光环，两段动画，Draco 压缩）给 app 的 `?space`；也是「Blender 模型 → GLB → app」的写法：`bpy.ops.export_scene.gltf(export_format='GLB', export_animations=True, export_yup=True)`，app 里 `engine/model.ts` 读 |
| `简报模板.md` | 把一个三维镜头交给别的 Agent 做时，简报怎么写 |

```bash
blender -b --factory-startup -P <引擎>/tools/blender/render.py -- --root . --shots shots_example --shot drop --still 3.2   # 看一张
blender -b --factory-startup -P <引擎>/tools/blender/render.py -- --root . --shots shots_example --shot drop --exr         # 渲整段
blender -b --factory-startup -P <引擎>/tools/blender/render.py -- --help                                                   # 全部参数
```

镜头模块先在 `tools/blender/` 找，再在项目的 `blender/` 找。`--scale 200` 出 4K 时，帧写到另一个目录（`--out assets/blender4k/镜头`），再用 `verify_frames.py` 和 1080p 比对。

测试：`python -m unittest tools/test_blender.py`，设了环境变量 `BLENDER`（Blender 的路径）才跑实渲核对，用处理器，二十来秒。

## 坑（Blender 5.x + Cycles）

1. **切点被运动模糊拖糊。** 关键帧只打在整数帧上时，Cycles 在快门内对相邻两帧线性插值；镜头里在第 n 帧硬切（换机位、换物体），快门的前半就会插值到上一机位，切点那帧糊成两个画面。`render.py` 在每帧的快门开、中、关各打一个关键帧；镜头的 `at(S, t)` 要按 `lib.frame_of(t, fps)`（这一帧自己的画面）判断切点，快门内的子帧时刻就判到同一边。快门长于一帧时邻帧的快门会叠在一起，这招不管用，硬切要拆成两个镜头。
2. **节点插槽的关键帧是 Bezier。** 给材质 / world 节点插槽 `keyframe_insert` 时，Blender 5 不认 `preferences.edit.keyframe_new_interpolation_type`（`clear_scene` 设的 LINEAR 也没用），插出来是 Bezier：值从第 0 帧起就在慢慢往下一个关键帧滑（金杯反射的天空提前好几秒变暗）。用 `lib.held_keys(插槽, [(帧, 值), …])`：插完到 action 的 F 曲线上改成 CONSTANT（5.x 是分层 action：`action.layers[].strips[].channelbags[].fcurves`，旧版 `action.fcurves`），每个值从前半帧起保持，整段快门看到同一个值。
3. **Map Range 的 SMOOTHSTEP 不能反着写。** Cycles 里 From Min 必须小于 From Max，反过来整段输出 0，不报错。要反向就交换 To Min / To Max，不要交换 From；`lib.smooth_range(N, L, 值, a, b, lo, hi)` 自动处理。
4. **金属要映出东西才像金属。** 一整片亮天空（`studio_world`）映在金属上是一片白，像塑料。`lib.studio_strips()`：一圈只在反射里看得见的竖条灯带（宽窄、亮度不一，中间留黑，可整圈转、可按帧换色降亮），Light Path 的 Is Glossy Ray 分流，相机和漫反射看到黑。**要设 `world.cycles.sampling_method = 'NONE'`**：Cycles 按非光泽射线建 world 的重要性图，这里全黑，不关就把灯带当成没有光，反射里全是噪点。灯带只管反射，照亮物体靠灯。
5. **发光体在调色里被压平。** 合成器的色调映射（Khronos PBR Neutral、AgX）和引擎的高光压缩会把很亮的发光体压回去：核心发光从 4.5 加到 8，屏幕上的峰值不变（约 210），只是更白更粉。很亮的饱和橙往白走时会变成三文鱼粉——发光色带的中间调取偏黄的橙（#D8761E / #FFBE48、#F09A22 / #FFC850）。要它是全画面最亮的点，在引擎合成里补：`cam_project.py` 按渲染相机把它投到画面上（每帧位置和视半径），场景在那里用滤色叠光晕和芯（2.2 倍视半径、0.35），满屏特写时减弱。
6. **材质里的数随时间走。** 驱动器表达式里的 `frame` 含运动模糊的子帧：`lib.drive_time(插槽, 每秒多少)` 写成 `offset + frame / fps × rate`，不用 Python 驱动（`--factory-startup` 下 Python 驱动不自动运行）。
7. **透明底的边会偏色。** 渲出来的颜色已经乘过透明度，直接做色调映射，半透明的边和中间就不是一个颜色，叠到亮底上有一圈彩边。`lib` 的合成器先除回原色再映射、映射完乘回去；玻璃上的高光透明度极小、亮度极高，照这样会没掉，所以超出两倍白的部分另外映射再加回去（`lib/comp.py` 开头）。自己接合成器时也要这样。
8. **灯光组的输出没有透明度。** Cycles 的 `Combined_<组>` 通道透明度恒为 1，透明底时要换上整图的；`render.py` 已经这么做。
9. **合成器的文件输出节点不认当前目录。** 给它相对路径，它写到盘符的根目录下。传绝对路径。
10. **脚本报错，Blender 照样退出 0。** 外面的脚本会以为渲完了。`render.py` 自己退出 1；自己写的脚本，命令里加 `--python-exit-code 1`。

`cam.json` 的四元数是 `[x, y, z, w]`（`render.py` 的 `write_camjson`，`engine/plate.ts` 也按这个读），`fov` 是竖直视角（度），相机朝自己的 −Z 看、+Y 朝上。
