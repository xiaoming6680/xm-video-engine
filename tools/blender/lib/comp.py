# 合成器：曝光 → 深度雾 → 色调映射。
# 显示变换在合成器里做（场景线性 → 色调映射 → 再解回线性），颜色管理用 Standard：
# 这样 PNG 是映射后的画面，EXR 存的是映射后画面的线性值（半浮点，引擎 plate.ts 当线性读、自己转 sRGB），两者看起来一样，
# 而 EXR 不会像 8 位 PNG 那样在后期调色时出色带。
import bpy

from .color import rgba

TONE = {'Khronos PBR Neutral': 'Khronos PBR Neutral sRGB', 'AgX': 'AgX Base sRGB', 'Filmic': 'Filmic sRGB', 'Standard': 'sRGB'}


def tone_compositor(sc, view='Khronos PBR Neutral', exposure=0.0, haze=None):
    """合成器：渲染层 → 曝光 →（深度雾）→ 色调映射（view 的 sRGB 色彩空间）→ 解回线性 → 输出。返回曝光节点（逐帧改 set_exposure）。
    深度雾用 mist 通道（world.mist_settings 的 start / depth，线性衰减）：color 是曝光之后的线性颜色（十六进制按 sRGB 转），
    amount 是最远处的雾的比例。"""
    cg = bpy.data.node_groups.new('tone', 'CompositorNodeTree')
    sc.compositing_node_group = cg
    cg.interface.new_socket('Image', in_out='OUTPUT', socket_type='NodeSocketColor')
    N, L = cg.nodes, cg.links
    rl = N.new('CompositorNodeRLayers')
    ex = N.new('CompositorNodeExposure')
    ex.name = 'exposure'
    ex.inputs['Exposure'].default_value = exposure
    a = N.new('CompositorNodeConvertColorSpace')
    a.from_color_space, a.to_color_space = 'scene_linear', TONE[view]
    b = N.new('CompositorNodeConvertColorSpace')
    b.from_color_space, b.to_color_space = 'sRGB', 'scene_linear'
    go = N.new('NodeGroupOutput')
    L.new(rl.outputs['Image'], ex.inputs['Image'])
    src = ex.outputs['Image']
    if haze:
        sc.view_layers[0].use_pass_mist = True
        w = sc.world or bpy.data.worlds.new('world')
        sc.world = w
        w.mist_settings.start = haze.get('start', 10.0)
        w.mist_settings.depth = haze.get('depth', 15.0)
        w.mist_settings.falloff = 'LINEAR'
        k = N.new('ShaderNodeMath')
        k.operation = 'MULTIPLY'
        k.use_clamp = True
        k.inputs[1].default_value = haze.get('amount', 1.0)
        L.new(rl.outputs['Mist'], k.inputs[0])
        mx = N.new('ShaderNodeMix')
        mx.data_type = 'RGBA'
        mx.clamp_factor = True
        mx.inputs['B'].default_value = rgba(haze.get('color', '#FFFFFF'))
        L.new(k.outputs[0], mx.inputs['Factor'])
        L.new(src, mx.inputs['A'])
        src = mx.outputs['Result']
    L.new(src, a.inputs['Image'])
    L.new(a.outputs['Image'], b.inputs['Image'])
    L.new(b.outputs['Image'], go.inputs['Image'])
    sc.render.use_compositing = True
    return ex


def set_exposure(ev):
    cg = bpy.context.scene.compositing_node_group
    if cg and 'exposure' in cg.nodes:
        cg.nodes['exposure'].inputs['Exposure'].default_value = ev
