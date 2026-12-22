# 材质。灯光和质感的做法参考 mg-styles-15（MIT）的 demos/04-3d-render。
import bpy

from .color import rgba


def new_mat(name):
    m = bpy.data.materials.new(name)
    try:
        m.use_nodes = True  # (5.x 起材质总是用节点，这个属性只为兼容旧版)
    except AttributeError:
        pass
    return m


def principled(name, base='#FFFFFF', rough=0.5, metal=0.0, trans=0.0, ior=1.45, coat=0.0, coat_rough=0.05,
               emit=None, es=0.0, alpha=1.0, sheen=0.0, sss=0.0, spec=0.5, sss_radius=None, sss_scale=None):
    m = new_mat(name)
    b = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    b.inputs['Base Color'].default_value = rgba(base) if isinstance(base, str) else base
    b.inputs['Roughness'].default_value = rough
    b.inputs['Metallic'].default_value = metal
    b.inputs['IOR'].default_value = ior
    b.inputs['Transmission Weight'].default_value = trans
    b.inputs['Coat Weight'].default_value = coat
    b.inputs['Coat Roughness'].default_value = coat_rough
    b.inputs['Sheen Weight'].default_value = sheen
    b.inputs['Subsurface Weight'].default_value = sss
    if sss_radius:
        b.inputs['Subsurface Radius'].default_value = sss_radius
    if sss_scale:
        b.inputs['Subsurface Scale'].default_value = sss_scale
    b.inputs['Specular IOR Level'].default_value = spec
    if emit:
        b.inputs['Emission Color'].default_value = rgba(emit)
        b.inputs['Emission Strength'].default_value = es
    b.inputs['Alpha'].default_value = alpha
    return m


def nodes(m):
    return m.node_tree.nodes, m.node_tree.links, next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')


def smooth_range(N, L, value, a, b, lo=0.0, hi=1.0):
    """Map Range（SMOOTHSTEP）：value 在 a 时是 lo、在 b 时是 hi，中间平滑过渡，返回输出插槽。value 是插槽或数。
    Cycles 的 SMOOTHSTEP 要 From Min < From Max，反过来（a > b）整段输出 0、不报错；所以 a > b 时这里交换 From 和 To，
    自己写 Map Range 要反向时也一样：换 To Min / To Max，不要换 From。"""
    if a > b:
        a, b, lo, hi = b, a, hi, lo
    mr = N.new('ShaderNodeMapRange')
    mr.interpolation_type = 'SMOOTHSTEP'
    mr.inputs['From Min'].default_value, mr.inputs['From Max'].default_value = a, b
    mr.inputs['To Min'].default_value, mr.inputs['To Max'].default_value = lo, hi
    if isinstance(value, (int, float)):
        mr.inputs['Value'].default_value = value
    else:
        L.new(value, mr.inputs['Value'])
    return mr.outputs['Result']


def add_rough_noise(m, lo, hi, scale=40.0, detail=6.0, coord='Object', bump=0.0, vec_scale=(1, 1, 1)):
    """粗糙度用噪声在 lo..hi 间变化（指纹、磨损、灰），可选一点凹凸。"""
    N, L, b = nodes(m)
    tc = N.new('ShaderNodeTexCoord')
    mp = N.new('ShaderNodeMapping')
    mp.inputs['Scale'].default_value = vec_scale
    nz = N.new('ShaderNodeTexNoise')
    nz.inputs['Scale'].default_value = scale
    nz.inputs['Detail'].default_value = detail
    mr = N.new('ShaderNodeMapRange')
    mr.inputs['To Min'].default_value = lo
    mr.inputs['To Max'].default_value = hi
    L.new(tc.outputs[coord], mp.inputs['Vector'])
    L.new(mp.outputs['Vector'], nz.inputs['Vector'])
    L.new(nz.outputs['Fac'], mr.inputs['Value'])
    L.new(mr.outputs['Result'], b.inputs['Roughness'])
    if bump > 0:
        bp = N.new('ShaderNodeBump')
        bp.inputs['Strength'].default_value = bump
        L.new(nz.outputs['Fac'], bp.inputs['Height'])
        L.new(bp.outputs['Normal'], b.inputs['Normal'])
    return m


def add_ao(m, distance=0.2, amount=0.55, samples=8):
    """接触处压暗底色（AO 乘进 Base Color）：小球缝、物体落地处有分量。只接在没连别的节点的底色上。"""
    N, L, b = nodes(m)
    ao = N.new('ShaderNodeAmbientOcclusion')
    ao.samples = samples
    ao.inputs['Distance'].default_value = distance
    mx = N.new('ShaderNodeMix')
    mx.data_type = 'RGBA'
    mx.blend_type = 'MULTIPLY'
    mx.inputs['Factor'].default_value = amount
    mx.inputs['A'].default_value = tuple(b.inputs['Base Color'].default_value)
    L.new(ao.outputs['AO'], mx.inputs['B'])
    L.new(mx.outputs['Result'], b.inputs['Base Color'])
    return m


def gummy(name, base='#FF4F6E', rough=0.16, coat=0.5, radius=(1.0, 0.35, 0.3), scale=0.12):
    """软糖：次表面散射 + 一层清漆（参考 04-3d-render 的 gummy）。"""
    m = principled(name, base, rough, coat=coat, coat_rough=0.04, sss=1.0, sss_radius=radius, sss_scale=scale, spec=0.55)
    nodes(m)[2].subsurface_method = 'BURLEY'
    return m


def chrome(name='chrome', base='#F4F3F6', rough=0.045):
    return principled(name, base, rough, metal=1.0)


def candy(name, base='#F2E8DC', rough=0.32, coat=1.0, spec=0.5):
    """糖衣塑料：底层稍粗、外面一层亮清漆。"""
    return principled(name, base, rough, coat=coat, coat_rough=0.06, spec=spec)


def wood(name, light='#C9A57A', dark='#9C7448', rough=0.45, scale=3.0, stretch=(1, 8, 1)):
    """浅色木纹贴面：拉长的波纹 + 噪声扰动。"""
    m = principled(name, light, rough)
    N, L, b = nodes(m)
    tc = N.new('ShaderNodeTexCoord')
    mp = N.new('ShaderNodeMapping')
    mp.inputs['Scale'].default_value = stretch
    wv = N.new('ShaderNodeTexWave')
    wv.wave_type = 'BANDS'
    wv.inputs['Scale'].default_value = scale
    wv.inputs['Distortion'].default_value = 6.0
    wv.inputs['Detail'].default_value = 4.0
    wv.inputs['Detail Scale'].default_value = 1.5
    ramp = N.new('ShaderNodeValToRGB')
    ramp.color_ramp.elements[0].color = rgba(dark)
    ramp.color_ramp.elements[1].color = rgba(light)
    ramp.color_ramp.elements[0].position = 0.25
    L.new(tc.outputs['Object'], mp.inputs['Vector'])
    L.new(mp.outputs['Vector'], wv.inputs['Vector'])
    L.new(wv.outputs['Fac'], ramp.inputs['Fac'])
    L.new(ramp.outputs['Color'], b.inputs['Base Color'])
    return m


def image_mat(name, path, emission=0.0, rough=0.4, alpha=False, coat=0.0, interp='Linear', extension='CLIP',
              sequence=None, base_dark=None):
    """贴图材质。emission > 0 时图同时当发光（屏幕）；sequence=(frame_start, frame_count, offset) 用序列帧。"""
    m = principled(name, '#FFFFFF', rough, coat=coat)
    N, L, b = nodes(m)
    tx = N.new('ShaderNodeTexImage')
    img = bpy.data.images.load(path, check_existing=True)
    if sequence:
        img.source = 'SEQUENCE'
        tx.image_user.frame_start, tx.image_user.frame_duration, tx.image_user.frame_offset = sequence
        tx.image_user.use_auto_refresh = True
    tx.image = img
    tx.interpolation = interp
    tx.extension = extension
    if base_dark:
        b.inputs['Base Color'].default_value = rgba(base_dark)
    else:
        L.new(tx.outputs['Color'], b.inputs['Base Color'])
    if emission > 0:
        L.new(tx.outputs['Color'], b.inputs['Emission Color'])
        b.inputs['Emission Strength'].default_value = emission
    if alpha:
        L.new(tx.outputs['Alpha'], b.inputs['Alpha'])
    return m, tx


def emission_mat(name, color, strength=1.0):
    m = new_mat(name)
    nt = m.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    em = nt.nodes.new('ShaderNodeEmission')
    em.inputs['Color'].default_value = rgba(color)
    em.inputs['Strength'].default_value = strength
    o = nt.nodes.new('ShaderNodeOutputMaterial')
    nt.links.new(em.outputs[0], o.inputs['Surface'])
    m.cycles.emission_sampling = 'NONE'
    return m
