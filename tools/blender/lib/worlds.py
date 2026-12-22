# 环境光（world）：纯色、影棚天空、只给反射看的灯带。
import math

import bpy

from .color import rgba
from .keyframes import drive_time, held_keys
from .materials import smooth_range


def use_world(w):
    """换场景的 world，保留旧 world 的 mist 设置（深度雾在 setup_render 里设，镜头之后才建 world）。"""
    sc = bpy.context.scene
    old = sc.world
    if old and old != w:
        for k in ('start', 'depth', 'falloff'):
            setattr(w.mist_settings, k, getattr(old.mist_settings, k))
    sc.world = w
    return w


def world_color(color='#000000', strength=1.0):
    sc = bpy.context.scene
    w = bpy.data.worlds.new('world')
    try:
        w.use_nodes = True
    except AttributeError:
        pass
    bg = next(n for n in w.node_tree.nodes if n.type == 'BACKGROUND')
    bg.inputs['Color'].default_value = rgba(color)
    bg.inputs['Strength'].default_value = strength
    return use_world(w)


def studio_world(ambient='#EADCF0', strength=0.35, sky='#F6E8F1', horizon=0.42, zenith=1.45):
    """影棚环境：漫反射看到一层暗的底色，反射光线看到一片亮的渐变天空（地平线暗、头顶亮）——
    镀铬和清漆就像映着一个大柔光箱，不会反出黑来（04-3d-render 的做法，这里不用 HDRI）。"""
    sc = bpy.context.scene
    w = bpy.data.worlds.new('studio')
    try:
        w.use_nodes = True
    except AttributeError:
        pass
    nt = w.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    N, L = nt.nodes, nt.links
    bg = N.new('ShaderNodeBackground')
    bg.inputs['Color'].default_value = rgba(ambient)
    bg.inputs['Strength'].default_value = strength
    tc = N.new('ShaderNodeTexCoord')
    sp = N.new('ShaderNodeSeparateXYZ')
    L.new(tc.outputs['Generated'], sp.inputs[0])
    mr = N.new('ShaderNodeMapRange')
    mr.interpolation_type = 'SMOOTHSTEP'
    mr.inputs['From Min'].default_value = -0.05
    mr.inputs['From Max'].default_value = 0.75
    mr.inputs['To Min'].default_value = horizon
    mr.inputs['To Max'].default_value = zenith
    L.new(sp.outputs['Z'], mr.inputs['Value'])
    bg2 = N.new('ShaderNodeBackground')
    bg2.inputs['Color'].default_value = rgba(sky)
    L.new(mr.outputs['Result'], bg2.inputs['Strength'])
    lp = N.new('ShaderNodeLightPath')
    mx = N.new('ShaderNodeMixShader')
    L.new(lp.outputs['Is Glossy Ray'], mx.inputs[0])
    L.new(bg.outputs[0], mx.inputs[1])
    L.new(bg2.outputs[0], mx.inputs[2])
    out = N.new('ShaderNodeOutputWorld')
    L.new(mx.outputs[0], out.inputs['Surface'])
    return use_world(w)


# 影棚灯带的默认排布：(方位角 °, 半宽 °, 亮度)，宽窄、亮度各不相同，中间留黑（If The Sun Burns Out 的金杯）
STRIPS = ((0, 6, 3.8), (58, 2.5, 6.4), (128, 11, 2.3), (196, 4, 5.1), (284, 8, 3.2))


def studio_strips(strips=STRIPS, color='#FFD9A8', strength=1.0, spin=0.0, wash=0.35, elev=(-80, -58, 33, 60), at=()):
    """给金属用的影棚灯带 world：只在反射里看得见的一圈竖条灯（相机和漫反射看到黑），金属映出几条亮带、中间是暗，
    比映一整片亮天空（studio_world）更有金属感。
      strips  每条 (方位角 °, 半宽 °, 亮度)：亮度从中心到 0.45 倍半宽是满的，到半宽处平滑落到 0
      spin    整圈每秒转多少度（0 = 不转）：光带一条条扫过金属面（驱动器按帧算，运动模糊照常）
      wash    灯带之间的一层暗底（相对灯带亮度）：金面不至于全黑、保住本色
      elev    仰角带 (起, 满, 满, 止)（°）：从脚下 −80° 渐亮到 −58°，到仰角 33° 后渐暗、60° 以上没有
      at      [(帧, 颜色, 亮度倍数)]：从这一帧起换色、降亮（held_keys，整段快门同一个值），例如熄灯后换冷蓝降到 0.55
    world.cycles.sampling_method 设成 'NONE'：Cycles 按非光泽射线建的重要性图在这里全黑，不关会把它当成没有光，
    反射里的灯带变成噪点。灯带只管反射，照亮物体还得靠灯。"""
    w = bpy.data.worlds.new('strips')
    try:
        w.use_nodes = True
    except AttributeError:
        pass
    nt = w.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    N, L = nt.nodes, nt.links

    def math_node(op, a=None, b=None):
        m = N.new('ShaderNodeMath')
        m.operation = op
        for i, v in enumerate((a, b)):
            if v is None:
                continue
            if isinstance(v, (int, float)):
                m.inputs[i].default_value = v
            else:
                L.new(v, m.inputs[i])
        return m.outputs[0]

    tc = N.new('ShaderNodeTexCoord')
    vec = tc.outputs['Generated']                    # world 里 Generated 是视线方向
    if spin:
        rot = N.new('ShaderNodeVectorRotate')
        rot.rotation_type = 'Z_AXIS'
        drive_time(rot.inputs['Angle'], math.radians(spin))
        L.new(vec, rot.inputs['Vector'])
        vec = rot.outputs['Vector']
    sp = N.new('ShaderNodeSeparateXYZ')
    L.new(vec, sp.inputs[0])
    az = math_node('ARCTAN2', sp.outputs['Y'], sp.outputs['X'])
    total = None
    for deg, half, gain in strips:
        wr = N.new('ShaderNodeMath')
        wr.operation = 'WRAP'
        L.new(math_node('SUBTRACT', az, math.radians(deg)), wr.inputs[0])
        wr.inputs[1].default_value, wr.inputs[2].default_value = -math.pi, math.pi
        d = math_node('ABSOLUTE', wr.outputs[0])
        s = smooth_range(N, L, d, math.radians(half), math.radians(half * 0.45), 0.0, gain)
        total = s if total is None else math_node('ADD', total, s)
    sn = [math.sin(math.radians(e)) for e in elev]
    band = math_node('MULTIPLY', smooth_range(N, L, sp.outputs['Z'], sn[0], sn[1], 0.0, 1.0),
                     smooth_range(N, L, sp.outputs['Z'], sn[3], sn[2], 0.0, 1.0))
    lum = math_node('MULTIPLY', band, math_node('ADD', total, wash))
    gain = N.new('ShaderNodeMath')
    gain.operation = 'MULTIPLY'
    L.new(lum, gain.inputs[0])
    bg = N.new('ShaderNodeBackground')
    if at:
        held_keys(gain.inputs[1], [(0, strength)] + [(f, strength * g) for f, _, g in at])
        held_keys(bg.inputs['Color'], [(0, rgba(color))] + [(f, rgba(c)) for f, c, _ in at])
    else:
        gain.inputs[1].default_value = strength
        bg.inputs['Color'].default_value = rgba(color)
    L.new(gain.outputs[0], bg.inputs['Strength'])
    dark = N.new('ShaderNodeBackground')
    dark.inputs['Strength'].default_value = 0.0
    lp = N.new('ShaderNodeLightPath')
    mx = N.new('ShaderNodeMixShader')
    L.new(lp.outputs['Is Glossy Ray'], mx.inputs[0])
    L.new(dark.outputs[0], mx.inputs[1])
    L.new(bg.outputs[0], mx.inputs[2])
    out = N.new('ShaderNodeOutputWorld')
    L.new(mx.outputs[0], out.inputs['Surface'])
    try:
        w.cycles.sampling_method = 'NONE'
    except AttributeError:
        pass
    return use_world(w)
