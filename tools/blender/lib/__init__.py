"""Blender 小工具，import lib 就全有了；render.py 和各个镜头表（shots 模块）共用。只在 Blender 自带的 Python 里跑（bpy）。
单位米，Z 轴向上。颜色写 sRGB 十六进制，进 Blender 前转线性。

  songdata     项目根目录、拍 / 小节 / 段落 / 歌词行的时间（Project）、歌曲时间 ↔ 帧号（frame_of）
  output       渲染设置：显卡、采样、降噪、运动模糊、透明底（setup_render），存 PNG / EXR
  comp         合成器：曝光、深度雾、色调映射（透明边不偏色）
  lightgroups  分灯光组输出，合成时再调每组的亮度和颜色
  materials    材质：糖果、镀铬、木纹、贴图、发光，粗糙度噪声、接触压暗
  shapes       几何：带倒角的盒子、圆柱、圆角板、字、软管、无缝背景
  lights       灯、只给反射看的卡片、可控落影，高光映的是哪个方向（mirror_dir、tube_dirs）
  worlds       环境光：纯色、影棚天空、只给反射看的灯带
  cameras      相机、朝向、视角，按要多虚算光圈（fstop_for），世界点投到画面上，读反解出来的机位（cam_file）
  keyframes    整段一次写进关键帧，节点插槽按帧换值、随时间走
  ease         缓动、分段插值、带种子的随机
  color        十六进制颜色 → 线性
  graph        接节点的小工具
  plan         render.py 用的：读镜头表、渲哪些帧、文件放哪、哪些渲好了
"""
from . import songdata as _songdata
from .color import hexlin, rgba
from .ease import clamp01, damped, ease_in, ease_io, ease_out, expo_out, hash01, keys, lerp, linear, smoothstep
from .songdata import HERE, Project, find_root, frame_of, set_root, time_of

try:
    import bpy  # noqa: F401
except ImportError:
    pass  # 普通 Python 里没有 bpy，只有上面几个和 plan 能用；单元测试就是这样测它们的
else:
    from .cameras import cam_file, cam_quat, camera, fstop_for, hand, look_at, project, vfov
    from .comp import TONE, set_exposure, tone_compositor
    from .keyframes import bake, drive_time, held_keys
    from .lightgroups import assign_groups, group_outputs
    from .lights import area, card, mirror_dir, only_glossy, point, shadow_pair, spot, tube_dirs
    from .materials import (add_ao, add_rough_noise, candy, chrome, emission_mat, gummy, image_mat, new_mat, nodes, principled,
                            smooth_range, wood)
    from .output import clear_scene, out_exr, out_png, pick_device, save_result, setup_render
    from .shapes import (bevel, box, curve_tube, cyc, cyl, instance, link, mesh_from_bm, plane, rounded_slab, smooth, sphere_mesh,
                         text_mesh)
    from .worlds import STRIPS, studio_strips, studio_world, use_world, world_color


def __getattr__(name):
    """lib.ROOT：项目根目录。set_root 会改它，所以每次现取。"""
    if name == 'ROOT':
        return _songdata.project_root()
    raise AttributeError(f'lib 里没有 {name}')
