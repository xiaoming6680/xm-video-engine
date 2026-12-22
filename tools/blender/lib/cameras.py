# 相机：建相机、朝向、视角，世界点投到画面上，手持的轻微漂移。
import math

import bpy
from mathutils import Quaternion, Vector

from .shapes import link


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


def hand(t, amp=0.0012, hz=0.32, seed=1):
    """手持的轻微漂移（米）：几个不成倍数的正弦相加，只取决于 t。"""
    n = lambda s: math.sin(t * hz * 6.283 * (1 + 0.13 * s) + s * 1.7) * 0.6 + math.sin(t * hz * 6.283 * (2.31 + 0.07 * s) + s * 4.1) * 0.4
    return Vector((n(seed) * amp, n(seed + 3) * amp, n(seed + 7) * amp * 0.7))
