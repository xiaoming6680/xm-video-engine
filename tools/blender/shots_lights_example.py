# 分灯光组的示例镜头 stage（给 render.py 用）：小台子上一颗镀铬球、三根柱子、地上一圈灯管，镜头左右慢摆一小节，首尾能接上循环。
# 三组灯各渲一套，亮度和颜色留到合成时调（app 里看：?relight，library/scenes/demo_relight.ts）：
#   sun   左边窗外斜进来的日光，带窗格的影子（环境光也归它）
#   lamps 头顶两盏灯
#   neon  地上那圈灯管。渲的时候给白光，合成时乘什么颜色就是什么颜色
#   blender -b --factory-startup -P tools/blender/render.py -- --shots shots_lights_example --shot stage
# 按项目的歌取第 2 小节，120 BPM 时 120 帧。1080p、96 采样，一帧几秒。
import math

import lib


def build(S):
    floor = lib.add_rough_noise(lib.principled('floor', '#4A4B52', 0.3), 0.16, 0.42, scale=3.0)
    lib.plane('floor', 40, 40, mat=floor)
    lib.plane('wall', 40, 12, (0, 5.0, 6.0), lib.principled('wall', '#8E8A86', 0.8), rot=(math.pi / 2, 0, 0))
    stone = lib.add_rough_noise(lib.principled('stone', '#C9C4BC', 0.6), 0.45, 0.75, scale=8.0, bump=0.08)
    for i, x in enumerate((-2.3, 0.1, 2.5)):
        lib.cyl(f'pillar{i}', 0.34, 6.0, (x, 2.4, 3.0), stone, verts=96)
        lib.box(f'foot{i}', (0.95, 0.95, 0.24), (x, 2.4, 0.12), stone, bev=0.02)
    lib.box('plinth', (1.1, 1.1, 0.5), (0, -0.3, 0.25), stone, bev=0.03)
    lib.instance('ball', lib.sphere_mesh('ball', 0.52, 96, 48, lib.chrome(rough=0.08)), (0, -0.3, 1.02))
    tube = lib.emission_mat('tube', '#FFFFFF', 14.0)
    tube.cycles.emission_sampling = 'AUTO'  # 它真的要照亮地面，不只是看得见
    ring = [(1.7 * math.cos(a), -0.3 + 1.7 * math.sin(a), 0.05) for a in (2 * math.pi * k / 48 for k in range(49))]
    lib.curve_tube('neon', ring, 0.028, tube)
    # 日光从左边的窗格里进来：窗框只挡光，镜头里看不到
    lib.spot('sun', (-13.0, -4.5, 8.5), (0, 0.4, 0.4), 26000, '#FFD6A0', angle=34, blend=0.1, radius=0.12)
    frame = lib.principled('frame', '#101010', 0.8)
    for k in range(6):
        lib.box(f'bar_v{k}', (0.06, 0.12, 7.0), (-7.0, -5.0 + 1.0 * k, 4.5), frame)
        lib.box(f'bar_h{k}', (0.06, 7.0, 0.12), (-7.0, -2.5, 2.4 + 0.95 * k), frame)
    lib.area('lamp_l', (-1.6, 0.6, 5.2), (-0.9, 1.2, 0), 0.7, 130, '#DCE6FF', shape='DISK')
    lib.area('lamp_r', (1.8, 0.6, 5.2), (1.1, 1.2, 0), 0.7, 130, '#DCE6FF', shape='DISK')
    lib.world_color('#0B0E16', 1.0)
    return S


def shot_stage(P):
    t0, t1 = P.bar(1), P.bar(2)

    def at(S, t):
        a = math.radians(-6 + 13 * math.sin(2 * math.pi * (t - t0) / (t1 - t0)))
        eye = (6.6 * math.sin(a), -0.3 - 6.6 * math.cos(a), 1.75)
        return {'cam': dict(eye=eye, target=(0, 0.2, 1.25), lens=36, fstop=1.4, focus=6.1), 'points': {'ball': (0, -0.3, 1.02)}}

    return dict(t0=t0, t1=t1 - 1 / 60, build=build, at=at, groups={'sun': ['sun', 'world'], 'lamps': ['lamp_*'], 'neon': ['neon']},
                render=dict(samples=96, threshold=0.015, exposure=0.2))


SHOTS = {'stage': shot_stage}
