# 灯：面光、点光、聚光，只给反射看的卡片，可控落影；高光映的是哪个方向（反过来就是灯该放哪）。
import math

import bpy
from mathutils import Quaternion, Vector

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


def mirror_dir(eye, p, normal):
    """从 eye 看过去，p 点的高光映的是哪个方向（单位向量）：视线碰到表面、绕法线反弹出去的方向，那边有什么就映出什么。
    要让这里亮：area(名字, Vector(p) + mirror_dir(eye, p, n) * 距离, p, 大小, 能量)；要让它暗：那个方向留黑，或放一块黑旗（card）。"""
    v, n = (Vector(p) - Vector(eye)).normalized(), Vector(normal).normalized()
    return v - 2 * v.dot(n) * n


def tube_dirs(eye, p, axis, count=13):
    """圆柱（管子、瓶子、针筒）上的长条高光映的方向。p 是轴上的一点，axis 是轴的方向。圆柱的法线绕轴一圈，映到的方向落在一个圆锥上：
    和轴的夹角等于视线和轴的夹角。返回朝镜头这半圈的 [(法线, 方向), …]，从一侧边缘到另一侧：灯放在第几个方向上，高光条就出现在管子的那个位置；
    一块横跨这个圆锥的长条灯，整支管子会亮一条。"""
    v, a = (Vector(p) - Vector(eye)).normalized(), Vector(axis).normalized()
    front = -(v - v.dot(a) * a).normalized()  # 正对镜头的那条法线
    ns = [Quaternion(a, math.pi * (k + 1) / (count + 1) - math.pi / 2) @ front for k in range(count)]
    return [(n, v - 2 * v.dot(n) * n) for n in ns]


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
