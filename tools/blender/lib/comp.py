# 合成器：整图走 曝光 → 深度雾 → 色调映射。分灯光组的那几路在 lightgroups.py。
# 显示变换在合成器里做（场景线性 → 色调映射 → 再解回线性），颜色管理用 Standard：
# 这样 PNG 是映射后的画面，EXR 存的是映射后画面的线性值（半浮点，引擎 plate.ts 当线性读、自己转 sRGB），两者看起来一样，
# 而 EXR 不会像 8 位 PNG 那样在后期调色时出色带。
# 透明底：渲出来的颜色已经乘过透明度，映射又是非线性的，直接映射的话半透明边缘的颜色和中间对不上（Khronos 下红多两成、
# 蓝少三成，叠到亮底上是一圈彩边）。所以先除回原色、映射、再乘回去。只这样做，透明底上的玻璃高光会没掉：它的透明度只有百分之几、
# 亮度却有好几倍白，映射完一乘就黑了。所以除回原色后只认到 COVER 倍白，超出的当成叠在透明东西上的光，另外映射再加回去。
# engine/plate.ts 的 tone 是同一套算法，改一边要改另一边。
import bpy

from .color import rgba
from .graph import add_node, calc, mix, through, vec

TREE = 'lib_comp'
TONE = {'Khronos PBR Neutral': 'Khronos PBR Neutral sRGB', 'AgX': 'AgX Base sRGB', 'Filmic': 'Filmic sRGB', 'Standard': None}
COVER = 2.0


def new_tree(sc):
    """场景换上一张空的合成器节点图，只有一个渲染层节点（名叫 layer）。"""
    tree = bpy.data.node_groups.new(TREE, 'CompositorNodeTree')
    if hasattr(sc, 'compositor_effects'):  # 5.3 起场景能挂一串合成器；旧名 compositing_node_group 到 6.0 就没有了
        sc.compositor_effects.clear()
        sc.compositor_effects.new(TREE).node_group = tree
    else:
        sc.compositing_node_group = tree
    sc.render.use_compositing = True
    tree.interface.new_socket('Image', in_out='OUTPUT', socket_type='NodeSocketColor')
    add_node(tree, 'CompositorNodeRLayers', name='layer')
    return tree


def haze_parts(sc, tree, haze):
    """深度雾：(比例, 雾的颜色) 两个插槽，整图和各灯光组共用。比例用 mist 通道（world.mist_settings 的 start / depth，线性）。"""
    if 'haze' not in tree.nodes:
        sc.view_layers[0].use_pass_mist = True
        w = sc.world or bpy.data.worlds.new('world')
        sc.world = w
        w.mist_settings.start = haze.get('start', 10.0)
        w.mist_settings.depth = haze.get('depth', 15.0)
        w.mist_settings.falloff = 'LINEAR'
        layer = tree.nodes['layer']
        calc(tree, 'MULTIPLY', layer.outputs['Mist'], haze.get('amount', 1.0), clamp=True).node.name = 'haze'
        # 雾的颜色乘上画面的透明度：透明底的空处不能凭空多出一层雾
        c = add_node(tree, 'CompositorNodeSetAlpha', name='haze_color', Type='Apply Mask', Image=rgba(haze.get('color', '#FFFFFF')))
        tree.links.new(layer.outputs['Alpha'], c.inputs['Alpha'])
    return tree.nodes['haze'].outputs[0], tree.nodes['haze_color'].outputs[0]


def tone_map(tree, src, view, alpha=None):
    """色调映射到 view 的样子，再解回线性。alpha：src 带半透明（颜色已经乘过它）时给透明度的插槽，做法见文件开头。"""
    if view not in TONE:
        raise SystemExit(f'没有这种色调映射：{view}（可以用 {"、".join(TONE)}）')
    if TONE[view] is None:
        return src

    def mapped(x):
        x = through(tree, x, 'CompositorNodeConvertColorSpace', from_color_space='scene_linear', to_color_space=TONE[view])
        return through(tree, x, 'CompositorNodeConvertColorSpace', from_color_space='sRGB', to_color_space='scene_linear')

    if alpha is None:
        return mapped(src)
    color = through(tree, src, 'CompositorNodePremulKey', Type='To Straight')
    rgb = add_node(tree, 'CompositorNodeSeparateColor')
    tree.links.new(color, rgb.inputs['Image'])
    peak = calc(tree, 'MAXIMUM', calc(tree, 'MAXIMUM', rgb.outputs['Red'], rgb.outputs['Green']), rgb.outputs['Blue'])
    clear = calc(tree, 'SUBTRACT', 1.0, alpha)
    # 盖住这个像素的东西的颜色：最多认到 COVER ÷ (1 − 透明度) 倍白，越不透明放得越宽，完全不透明就是原样
    limit = calc(tree, 'DIVIDE', COVER, calc(tree, 'MAXIMUM', calc(tree, 'MULTIPLY', clear, peak), 1e-6))
    cover = vec(tree, 'SCALE', color, calc(tree, 'MINIMUM', 1.0, limit))
    # 超出的是叠在透明东西上的光：摊回没被盖住的那部分面积，单独映射
    light = vec(tree, 'SUBTRACT', src, vec(tree, 'SCALE', cover, alpha))
    light = vec(tree, 'SCALE', light, calc(tree, 'DIVIDE', 1.0, calc(tree, 'MAXIMUM', clear, 1e-6)))
    out = add_node(tree, 'CompositorNodeSetAlpha', Type='Replace Alpha')
    tree.links.new(vec(tree, 'ADD', vec(tree, 'SCALE', mapped(cover), alpha), vec(tree, 'SCALE', mapped(light), clear)), out.inputs['Image'])
    tree.links.new(alpha, out.inputs['Alpha'])
    return out.outputs[0]


def tone_compositor(sc, view='Khronos PBR Neutral', exposure=0.0, haze=None, linear=False):
    """整图：渲染层 → 曝光 →（深度雾）→ 色调映射 → 输出（save_result 存它）。linear=True 不做映射，出场景线性值。
    深度雾的 color 是曝光之后的线性颜色（十六进制按 sRGB 转），amount 是最远处的雾的比例。"""
    tree = new_tree(sc)
    src = through(tree, tree.nodes['layer'].outputs['Image'], 'CompositorNodeExposure', name='exposure', Exposure=exposure)
    if haze:
        k, color = haze_parts(sc, tree, haze)
        src = mix(tree, k, src, color)
    if not linear:
        src = tone_map(tree, src, view, tree.nodes['layer'].outputs['Alpha'] if sc.render.film_transparent else None)
    tree.links.new(src, add_node(tree, 'NodeGroupOutput').inputs['Image'])
    return tree


def set_exposure(ev):
    """改曝光（EV），整图和各灯光组一起改。"""
    tree = bpy.data.node_groups.get(TREE)
    for n in tree.nodes if tree else ():
        if n.name.startswith('exposure'):
            n.inputs['Exposure'].default_value = ev
