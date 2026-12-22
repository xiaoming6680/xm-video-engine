# 相机：建相机、朝向、视角，世界点投到画面上，读反解出来的机位，手持的轻微漂移。
import json
import math
import os

import bpy
from mathutils import Quaternion, Vector

from .shapes import link
from .songdata import project_root


def look_at(ob, target, track='-Z'):
    d = Vector(target) - ob.location
    ob.rotation_euler = d.to_track_quat(track, 'Y').to_euler()


def camera(name='cam', lens=50, sensor=36, fstop=2.0, focus=None, clip=(0.05, 200), dof=True):
    """相机：传感器按宽度算（sensor_fit = HORIZONTAL，cam.json 里的竖直视角按这个换算）。"""
    cd = bpy.data.cameras.new(name)
    cd.lens = lens
    cd.sensor_width = sensor
    cd.sensor_fit = 'HORIZONTAL'
    cd.clip_start, cd.clip_end = clip
    cd.dof.use_dof = dof
    cd.dof.aperture_fstop = fstop
    cd.dof.aperture_blades = 7
    cd.dof.aperture_rotation = math.radians(12)
    if focus is not None:
        cd.dof.focus_distance = focus
    ob = link(bpy.data.objects.new(name, cd))
    ob.rotation_mode = 'QUATERNION'
    bpy.context.scene.camera = ob
    return ob


def cam_quat(eye, target, roll=0.0):
    """相机朝向：从 eye 看 target，上方靠 +Z，再绕视线转 roll（弧度）。"""
    q = (Vector(target) - Vector(eye)).to_track_quat('-Z', 'Y')
    if roll:
        q = q @ Quaternion((0, 0, 1), roll)
    return q


def vfov(lens, sensor=36.0, res=(1920, 1080)):
    """竖直视角（度），sensor_fit = HORIZONTAL。"""
    hf = 2 * math.atan(sensor / (2 * lens))
    return math.degrees(2 * math.atan(math.tan(hf / 2) * res[1] / res[0]))


def fstop_for(blur, lens, focus, dist, sensor=36.0):
    """要让离镜头 dist 米的东西虚成一个直径是画面宽 blur 倍的圆（0.02 = 2%），光圈给多少。lens 焦距（毫米），focus 对焦距离（米）。"""
    f = lens / 1000
    return f * f * abs(dist - focus) / (dist * (focus - f)) / (blur * sensor / 1000)


def project(eye, target, lens, p, roll=0.0, sensor=36.0, res=(1920, 1080)):
    """世界点 p 在画面上的位置（0..1，左上为原点）和深度；镜头后面返回 None。"""
    q = cam_quat(eye, target, roll)
    v = q.inverted() @ (Vector(p) - Vector(eye))
    if v.z >= -1e-6:
        return None
    f = lens / sensor  # 焦距 / 传感器宽
    x = 0.5 + f * v.x / -v.z
    y = 0.5 - f * v.y / -v.z * res[0] / res[1]
    return x, y, -v.z


def cam_file(path):
    """反解出来的机位（tools/blender/camfit.py 的输出，或别的镜头的 cam.json；相对路径从项目根目录算）→ 函数 t（歌曲秒）→
    at() 的 cam 用的 {eye, quat, lens}。两帧之间插值，头尾之外停在头尾。用 quat 定朝向时要另给 focus（对焦距离）。"""
    with open(os.path.join(project_root(), path), encoding='utf-8') as fh:
        d = json.load(fh)
    rows = [(Vector(r['p']), Quaternion((r['q'][3], *r['q'][:3])), r['lens']) for r in d['frames']]

    def at(t):
        x = min(max(t * d['fps'] - d['first'], 0.0), len(rows) - 1.0)
        (p0, q0, l0), (p1, q1, l1) = rows[int(x)], rows[min(int(x) + 1, len(rows) - 1)]
        u = x - int(x)
        return {'eye': p0.lerp(p1, u), 'quat': q0.slerp(q1, u), 'lens': l0 + (l1 - l0) * u}

    return at


def hand(t, amp=0.0012, hz=0.32, seed=1):
    """手持的轻微漂移（米）：几个不成倍数的正弦相加，只取决于 t。"""
    n = lambda s: math.sin(t * hz * 6.283 * (1 + 0.13 * s) + s * 1.7) * 0.6 + math.sin(t * hz * 6.283 * (2.31 + 0.07 * s) + s * 4.1) * 0.4
    return Vector((n(seed) * amp, n(seed + 3) * amp, n(seed + 7) * amp * 0.7))
