# 分灯光组输出：每组灯单独存一套画面，合成时每组随时间给增益和颜色，灯跟着音乐亮灭不用重渲（引擎 engine/plate.ts 的 PlateSet）。
# 灯光是相加的，所以各组在场景线性下直接相加就是整图。存的一律是线性值：色调映射是非线性的，映射过再加就对不上了。
import fnmatch
import re

import bpy

from . import comp
from .graph import add_node, mix, through

REST, HAZE = 'rest', 'haze'
NAME = re.compile(r'[A-Za-z][A-Za-z0-9_-]{0,31}')  # 当文件夹名、网址、EXR 通道名用
# 会发光的节点：类型 → (强度插槽, 颜色插槽)
LIT = {'EMISSION': ('Strength', 'Color'), 'BACKGROUND': ('Strength', 'Color'), 'BSDF_PRINCIPLED': ('Emission Strength', 'Emission Color'),
       'PRINCIPLED_VOLUME': ('Emission Strength', 'Emission Color')}


def _tree_emits(tree, seen=()):
    """节点树里有没有会发光的节点：强度和颜色都不是 0（接了线的看不出是多少，当作不是 0）。"""
    for n in tree.nodes if tree else ():
        if n.type in LIT:
            strength, color = (n.inputs[s] for s in LIT[n.type])
            if (strength.is_linked or strength.default_value > 0) and (color.is_linked or any(c > 0 for c in color.default_value[:3])):
                return True
        if n.type == 'GROUP' and n.node_tree and n.node_tree not in seen and _tree_emits(n.node_tree, (*seen, n.node_tree)):
            return True
    return False


def _emits(ob):
    if ob.type == 'LIGHT':
        return True
    return any(s.material and _tree_emits(s.material.node_tree) for s in getattr(ob, 'material_slots', ()))


def _scene_objects(sc):
    """场景里的全部物体，含集合实例里的。"""
    dg = bpy.context.evaluated_depsgraph_get()
    return sorted({i.object.original for i in dg.object_instances} | set(sc.objects), key=lambda ob: ob.name)


def _resolve(item, obs, where):
    """groups 里的一项 → 物体列表（'world' 是环境光）。"""
    if isinstance(item, bpy.types.World) or item == 'world':
        return ['world']
    if isinstance(item, bpy.types.Object):
        return [item]
    hits = [ob for ob in obs if fnmatch.fnmatchcase(ob.name, str(item))]
    if not hits:
        lit = '、'.join(ob.name for ob in obs if _emits(ob)) or '（没有）'
        raise SystemExit(f'groups 的 {where} 组里写的 {item!r} 在场景里找不到。场景里会发光的有：{lit}')
    return hits


def assign_groups(sc, spec):
    """按 spec（{组名: [灯或发光物体的名字、物体本身、'world']}，名字可以用 * 通配）分组，返回组名列表。
    没写进任何组、但会发光的东西归到 rest 组，这样各组加起来总等于整图；都写到了就没有 rest。"""
    obs = _scene_objects(sc)
    owner = {}
    if len({g.lower() for g in spec}) < len(spec):
        raise SystemExit(f'灯光组的名字只差大小写，在 Windows 上会存进同一个文件夹：{"、".join(spec)}')
    for g, items in spec.items():
        if not NAME.fullmatch(g):
            raise SystemExit(f'灯光组的名字 {g!r} 不行：要字母开头，只用字母、数字、_、-，最多 32 个')
        if g == HAZE:
            raise SystemExit('haze 这个组名留给深度雾，换一个')
        for item in [items] if isinstance(items, str) or not hasattr(items, '__iter__') else items:
            for ob in _resolve(item, obs, g):
                if owner.setdefault(ob, g) != g:
                    raise SystemExit(f'{getattr(ob, "name", ob)} 同时写在 {owner[ob]} 和 {g} 两组里，只能归一组')
    if 'world' in owner and not sc.world:
        raise SystemExit("groups 里写了 'world'，但场景没有环境光（build 里没有建）")
    left = [ob for ob in obs if ob not in owner and not ob.hide_render and _emits(ob)]
    if sc.world and 'world' not in owner and _tree_emits(sc.world.node_tree):
        left.append('world')
    owner.update(dict.fromkeys(left, REST))
    names = list(spec) + ([REST] if left and REST not in spec else [])
    if left:
        print(f'[灯光组] 没写进 groups、归到 {REST} 组的：{"、".join(getattr(ob, "name", ob) for ob in left)}', flush=True)
    layer = sc.view_layers[0]
    for g in names:
        layer.lightgroups.add(name=g)
    for ob, g in owner.items():
        (sc.world if ob == 'world' else ob).lightgroup = g
    return names


def _writer(sc, tree, folder, kind, codec):
    """往 folder/<组>_####.<格式> 存的文件输出节点。"""
    out = add_node(tree, 'CompositorNodeOutputFile', directory=folder, file_name='', save_as_render=kind == 'png')
    f = out.format
    f.media_type = 'IMAGE'
    f.file_format = 'OPEN_EXR' if kind == 'exr' else 'PNG'
    f.color_mode = 'RGBA' if sc.render.film_transparent else 'RGB'
    f.color_depth = '16' if kind == 'exr' else '8'
    if kind == 'exr':
        f.exr_codec = codec
    else:
        f.compression = 15
    return out


def group_outputs(sc, names, folder, kinds=('exr',), codec='ZIP', exposure=0.0, haze=None, denoise=True):
    """每组一路：降噪（各降各的，带反照率和法线）→ 深度雾 → 曝光 → 存 folder/<组>_<帧号>.<格式>，渲染这一帧时一起写出来。
    透明底时每组带的都是整图的透明度。有深度雾就多一组 haze：雾本身的颜色，不随灯变。返回实际的组名。
    PNG 是 8 位 sRGB，超过 1 的高光会被切掉，只拿来看；给引擎用 EXR。"""
    tree = bpy.data.node_groups[comp.TREE]
    layer = tree.nodes['layer']
    sc.view_layers[0].cycles.denoising_store_passes = denoise
    outs = {}
    if haze:
        fog, color = comp.haze_parts(sc, tree, haze)
        outs[HAZE] = mix(tree, fog, (0, 0, 0, 1), color)
    for g in names:
        src = layer.outputs['Combined_' + g]
        if denoise:
            dn = add_node(tree, 'CompositorNodeDenoise')
            for s, d in ((src, 'Image'), (layer.outputs['Denoising Albedo'], 'Albedo'), (layer.outputs['Denoising Normal'], 'Normal')):
                tree.links.new(s, dn.inputs[d])
            src = dn.outputs[0]
        src = through(tree, src, 'CompositorNodeExposure', name=f'exposure_{g}', Exposure=exposure)
        outs[g] = mix(tree, fog, src, (0, 0, 0, 1)) if haze else src
    writers = [_writer(sc, tree, folder, k, codec) for k in kinds]
    for g, src in outs.items():
        if sc.render.film_transparent:
            alpha = add_node(tree, 'CompositorNodeSetAlpha', Type='Replace Alpha')
            tree.links.new(src, alpha.inputs['Image'])
            tree.links.new(layer.outputs['Alpha'], alpha.inputs['Alpha'])
            src = alpha.outputs[0]
        for w in writers:
            w.file_output_items.new('RGBA', f'{g}_####')
            tree.links.new(src, w.inputs[f'{g}_####'])
    return list(outs)
