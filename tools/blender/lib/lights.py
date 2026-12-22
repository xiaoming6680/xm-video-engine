# 灯：面光、点光、聚光，只给反射看的卡片，可控落影。
import math

import bpy

from .cameras import look_at
from .color import hexlin
from .materials import emission_mat
from .shapes import link


def area(name, loc, target, size, energy, color='#FFFFFF', size_y=None, shape='RECTANGLE', spread=180):
    ld = bpy.data.lights.new(name, 'AREA')
    ld.energy = energy
    ld.color = hexlin(color)
    ld.shape = shape
    ld.size = size
    if size_y:
        ld.size_y = size_y
    ld.spread = math.radians(spread)
    ob = link(bpy.data.objects.new(name, ld))
    ob.location = loc
    look_at(ob, target)
    return ob


def point(name, loc, energy, color='#FFFFFF', radius=0.05):
    ld = bpy.data.lights.new(name, 'POINT')
    ld.energy = energy
    ld.color = hexlin(color)
    ld.shadow_soft_size = radius
    ob = link(bpy.data.objects.new(name, ld))
    ob.location = loc
    return ob


def spot(name, loc, target, energy, color='#FFFFFF', angle=60, blend=0.4, radius=0.03):
    ld = bpy.data.lights.new(name, 'SPOT')
    ld.energy = energy
    ld.color = hexlin(color)
    ld.spot_size = math.radians(angle)
    ld.spot_blend = blend
    ld.shadow_soft_size = radius
    ob = link(bpy.data.objects.new(name, ld))
    ob.location = loc
    look_at(ob, target)
    return ob


def only_glossy(ob):
    """只在反射里出现（不照亮、不投影、相机看不见）：给镀铬和清漆一块可控的亮面 / 暗面。"""
    ob.visible_camera = False
    ob.visible_diffuse = False
    ob.visible_shadow = False
    ob.visible_transmission = False
    ob.visible_volume_scatter = False
    ob.visible_glossy = True
    return ob


def card(name, loc, target, w, h, color, strength=1.0):
    """反射用的发光卡片（亮灯条或压暗的黑旗），只出现在反射里。"""
    me = bpy.data.meshes.new(name)
    me.from_pydata([(-w / 2, -h / 2, 0), (w / 2, -h / 2, 0), (w / 2, h / 2, 0), (-w / 2, h / 2, 0)], [], [(0, 1, 2, 3)])
    me.materials.append(emission_mat(name + '_m', color, strength))
    ob = link(bpy.data.objects.new(name, me))
    ob.location = loc
    look_at(ob, target, 'Z')
    return only_glossy(ob)


def shadow_pair(name, loc, target, energy, blockers, angle=56, blend=0.6, radius=0.4):
    """可控落影（04-3d-render 的做法）：同一位置一正一负两盏聚光，正的只被 blockers 挡、负的不投影，
    其余地方正负相消，只剩 blockers 的影子；energy 随时间变就是影子渐浓（逐帧改 data.energy，两盏一起）。"""
    coll = bpy.data.collections.new(name + '_blockers')
    for ob in blockers:
        coll.objects.link(ob)
    pair = []
    for sgn, shd in ((1.0, True), (-1.0, False)):
        ob = spot(f'{name}_{"pos" if sgn > 0 else "neg"}', loc, target, sgn * energy, angle=angle, blend=blend, radius=radius)
        ob.data.use_shadow = shd
        ob.visible_glossy = False
        ob.visible_transmission = False
        ob.visible_volume_scatter = False
        if shd:
            ob.light_linking.blocker_collection = coll
        pair.append(ob)
    return pair
