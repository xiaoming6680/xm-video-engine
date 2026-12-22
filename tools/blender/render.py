"""Blender 渲序列帧的通用驱动：一个镜头 = 歌曲时间段 + 每一帧的相机 / 物体 / 灯的状态（写在单独的 shots 模块里）。

  blender -b --factory-startup -P tools/blender/render.py -- --shots shots_example --shot drop --still 3.2   # 看一张
  blender -b --factory-startup -P tools/blender/render.py -- --shots shots_example --shot drop --exr         # 渲整段给引擎用
  blender -b --factory-startup -P tools/blender/render.py -- --help                                          # 全部参数

输出 assets/blender/<镜头>/<歌曲帧号>.exr（或 .png），同目录写 cam.json（每帧相机，engine/plate.ts 的格式，axes = blender）和
frames.json（渲好了哪些帧、用什么设置渲的）。分灯光组的镜头每组一个子目录：assets/blender/<镜头>/<组>/<歌曲帧号>.exr，
app 里用 engine/plate.ts 的 PlateSet 读，每组随时间给亮度和颜色。
先把整段的相机和动画物体打上关键帧（每帧快门的开、中、关几处，Cycles 的运动模糊只在这几处取位置），再逐帧渲。
已经渲好的帧跳过（断点续渲）。渲整段时占着渲染锁（tools/gpu_lock.py），几个渲染排队用显卡。

shots 模块：SHOTS = {'名字': 函数(P) → dict}，P 是 lib.Project（拍、小节、歌词行时间）。返回的 dict：
  t0, t1（歌曲秒）, fps=60, res=(1920, 1080)
  render = dict(…)  lib.setup_render 的参数，加上 dof、motion_steps。常用的：
      samples=128, view='Khronos PBR Neutral', exposure=0.0
      mblur=True, shutter=0.5    运动模糊：快门几帧，以这一帧为中心
      motion_steps=1             快门内按几步取位置（1 = 开、中、关三处，每加 1 再对半分）：快门长于一帧、又在转弯时给 2–3
      dof=True                   景深（光圈、对焦在 at() 的 cam 里）
      transparent=False, glass=False   透明底；玻璃后面也透。有玻璃高光、发光的东西要存 EXR，PNG 存不下几乎透明却很亮的像素
      linear=False               不做色调映射，存场景线性值（默认存 EXR）
      haze=dict(color, start, depth, amount)   深度雾
  groups = {'组名': ['灯或发光物体的名字', 'lamp*', 'world'], …}（或 函数(S) → 这样的 dict）   分灯光组输出，每组单独降噪、存场景线性值。
      'world' 是环境光，名字可以用 * 通配；没写到的灯归到 rest 组，各组加起来总等于整图。一正一负配对的灯要放同一组
  whole = False      分灯光组时也存合在一起的整图
  build(S) → S       搭场景（S 里已有 'P'、'cam'、'shot'），要动的物体放进 S，或按名字能在 bpy.data.objects 里找到
  at(S, t) → 这一刻的状态（只取决于 t；t 也会是快门开 / 关的子帧时刻）。镜头里要硬切（换机位、换物体）时按 lib.frame_of(t, fps)
    （这一帧自己的画面）判断，快门内的子帧就和这一帧判到同一边，切点不会被运动模糊拖糊；快门长于一帧时邻帧的快门会叠在一起，硬切要拆成两个镜头
      'cam': {eye, target, lens=50, fstop=2.8, focus=None（= 到 target 的距离）, roll=0}，朝向也可以直接给 quat 代替 target（要写 focus）
      'objs': {名字: {loc, rot（欧拉）| quat, scale}}   'lights': {灯名: 能量}   'exposure': ev
      'points': {名字: (x, y, z)}  这一帧画面里要让引擎对齐的点（Blender 坐标），写进 cam.json
  pre_render(S, t)   可选：渲这一帧之前改节点、藏物体（值不用打关键帧时）。材质 / world 节点里的数随时间变用 lib.held_keys
"""
import contextlib
import importlib.util
import os
import shutil
import sys
import time
import traceback

import bpy
from mathutils import Quaternion, Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import lib  # noqa: E402
from lib import plan  # noqa: E402


def load_module(path):
    spec = importlib.util.spec_from_file_location(os.path.splitext(os.path.basename(path))[0], path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


gpu_lock = load_module(os.path.join(os.path.dirname(lib.HERE), 'gpu_lock.py'))


def load_shots(name):
    """镜头表模块。它旁边的 .py 可以直接 import。"""
    if name.endswith('.py') or os.sep in name or '/' in name:
        path = name if os.path.isabs(name) else os.path.join(lib.ROOT, name)
        found = path if os.path.exists(path) else None
    else:
        found = next((p for p in (os.path.join(lib.HERE, name + '.py'), os.path.join(lib.ROOT, 'blender', name + '.py'),
                                  os.path.join(lib.ROOT, 'tools', 'blender', name + '.py')) if os.path.exists(p)), None)
    if not found:
        raise SystemExit(f'找不到镜头表 {name}（模块名在 tools/blender/ 和项目的 blender/ 里找，也可以写 .py 路径）')
    sys.path.insert(0, os.path.dirname(found))
    return load_module(found)


# ------------------------------------------------------------------ 每帧状态 → 关键帧

def cam_state(st, dof=True):
    """at() 的 'cam' → (位置, 朝向四元数, 焦距, 光圈, 对焦距离)。"""
    c = st['cam']
    if not isinstance(c, dict):  # 旧写法：(eye, target, lens, fstop, focus[, roll])
        eye, tgt, lens, fst, fd, *rest = c
        c = dict(eye=eye, target=tgt, lens=lens, fstop=fst, focus=fd, roll=rest[0] if rest else 0.0)
    eye, tgt, focus = Vector(c['eye']), c.get('target'), c.get('focus')
    if tgt is None and c.get('quat') is None:
        raise SystemExit("镜头 at() 的 cam 要给 target 或 quat")
    if focus is None:
        if tgt is None and dof:
            raise SystemExit("镜头 at() 的 cam 用 quat 定朝向时要写 focus（对焦距离，米），或在 render 里写 dof=False")
        focus = (Vector(tgt) - eye).length if tgt is not None else 10.0
    q = Quaternion(c['quat']) if c.get('quat') is not None else lib.cam_quat(eye, tgt, float(c.get('roll', 0.0)))
    return eye, q, float(c.get('lens', 50.0)), float(c.get('fstop', 2.8)), float(focus)


def obj_state(v):
    if isinstance(v, dict):
        return v
    loc, rot = v
    return {'loc': loc, 'rot': rot}


def find(S, name):
    v = S.get(name)
    return v if isinstance(v, bpy.types.Object) else bpy.data.objects[name]


def bake_cam(cam, states, kf, dof):
    rows, prev = [], None
    for st in states:
        eye, q, lens, fst, fd = cam_state(st, dof)
        if prev is not None and prev.dot(q) < 0:
            q.negate()  # (四元数插值走短的那边)
        prev = q
        rows.append((tuple(eye), tuple(q), lens, fst, fd))
    for ob, path, vals in zip((cam, cam, cam.data, cam.data, cam.data),
                              ('location', 'rotation_quaternion', 'lens', 'dof.aperture_fstop', 'dof.focus_distance'), zip(*rows)):
        lib.bake(ob, path, kf, vals)


def bake_obj(ob, seq, kf):
    chans = {k for s in seq for k, x in s.items() if x is not None}
    if 'loc' in chans:
        lib.bake(ob, 'location', kf, [tuple(s['loc']) for s in seq])
    if 'rot' in chans:
        ob.rotation_mode = 'XYZ'
        lib.bake(ob, 'rotation_euler', kf, [tuple(s['rot']) for s in seq])
    if 'quat' in chans:
        ob.rotation_mode = 'QUATERNION'
        lib.bake(ob, 'rotation_quaternion', kf, [tuple(s['quat']) for s in seq])
    if 'scale' in chans:
        lib.bake(ob, 'scale', kf, [(x, x, x) if isinstance(x, (int, float)) else tuple(x) for x in (s['scale'] for s in seq)])


def bake_all(S, shot, frames):
    """整段的相机、物体、灯打上关键帧，返回 (关键帧数, 动的物体数)。"""
    ro = shot['render']
    kf = plan.key_times(frames, ro['shutter'] if ro['mblur'] else 0.0, ro['motion_steps'])
    states = [shot['at'](S, f / shot['fps']) for f in kf]
    bake_cam(S['cam'], states, kf, ro['dof'])
    moving = [S['cam']]
    for name in {k: 1 for st in states for k in st.get('objs', {})}:
        moving.append(find(S, name))
        bake_obj(moving[-1], [obj_state(st['objs'][name]) for st in states], kf)
    for name in {k: 1 for st in states for k in st.get('lights', {})}:
        ob = find(S, name)
        lib.bake(ob.data, 'energy', kf, [st['lights'].get(name, ob.data.energy) for st in states])
    for ob in moving:
        ob.cycles.motion_steps = ro['motion_steps']
    return len(kf), len(moving) - 1


def write_camjson(S, shot, path):
    """每帧相机（plate.ts 的 PlateCam，Blender 坐标：axes = blender），镜头前后各多一帧。"""
    fps, res, cd = shot['fps'], shot['res'], S['cam'].data
    f0, f1 = lib.frame_of(shot['t0'], fps), lib.frame_of(shot['t1'], fps)
    near, far = round(cd.clip_start, 4), round(cd.clip_end, 3)
    rows = []
    for f in range(f0 - 1, f1 + 2):
        st = shot['at'](S, f / fps)
        eye, q, lens, _, fd = cam_state(st, shot['render']['dof'])
        r = {'f': f, 'p': [round(v, 5) for v in eye], 'q': [round(q.x, 6), round(q.y, 6), round(q.z, 6), round(q.w, 6)],
             'fov': round(lib.vfov(lens, cd.sensor_width, res), 5), 'lens': round(lens, 4), 'focus': round(fd, 4), 'near': near, 'far': far}
        if st.get('points'):
            r['points'] = {k: [round(float(c), 5) for c in v] for k, v in st['points'].items()}
        rows.append(r)
    plan.dump_json(path, {'fps': fps, 'first': f0 - 1, 'axes': 'blender', 'sensor': cd.sensor_width, 'res': list(res), 'shot': shot['id'],
                          't0': shot['t0'], 't1': shot['t1'], 'frames': rows}, separators=(',', ':'))
    print('CAMJSON', path, len(rows), flush=True)


# ------------------------------------------------------------------ 搭场景、渲染

def build_scene(shot, P, a):
    lib.clear_scene()
    ro = dict(shot['render'])
    dof = ro.pop('dof')
    ro.pop('motion_steps')
    sc = lib.setup_render(fps=shot['fps'], res=shot['res'], pct=a.scale, **ro)
    if a.seed is not None:
        sc.cycles.use_animated_seed = False
        sc.cycles.seed = a.seed
    S = {'P': P, 'cam': lib.camera('cam', dof=dof), 'shot': shot}
    t = time.time()
    S = shot['build'](S) or S
    print(f'BUILD {shot["id"]} {time.time() - t:.1f}s, {len(bpy.data.objects)} objects', flush=True)
    for ob in bpy.data.objects:
        if ob.name.startswith(tuple(a.disable)):
            ob.hide_render = True
    return S


def plan_files(shot, a):
    """这次的文件放哪、存什么格式。"""
    sid = shot['id']
    if a.still:
        return plan.Files(a.out or os.path.join(lib.ROOT, 'out', 'blender', sid), ['png'], still=sid + a.tag, fps=shot['fps'])
    preview = a.scale != 100 or a.every > 1  # 不写进正式目录：不然会被正式渲染当成已经渲好
    out = a.out or (os.path.join(lib.ROOT, 'out', 'blender', sid + '_preview') if preview else os.path.join(lib.ROOT, 'assets', 'blender', sid))
    exr = a.exr or shot['groups'] or shot['render']['linear']
    kinds = ['exr', 'png'] if exr and a.png else ['exr'] if exr else ['png']
    return plan.Files(out, kinds, whole=not shot['groups'] or shot['whole'] or a.whole, fps=shot['fps'])


def split_lights(S, shot, files, a):
    """按镜头表分灯光组、接好每组的输出，返回渲染时临时放文件的目录（没分组是 None）。"""
    if not shot['groups']:
        return None
    sc, ro = bpy.context.scene, shot['render']
    names = lib.assign_groups(sc, shot['groups'](S) if callable(shot['groups']) else shot['groups'])
    part = os.path.join(files.folder, f'.part-{os.getpid()}')
    os.makedirs(part, exist_ok=True)
    files.groups = lib.group_outputs(sc, names, part, files.kinds, a.codec, ro['exposure'], ro['haze'], ro['denoise'])
    if not files.whole:
        sc.cycles.use_denoising = False  # 整图不存，省下它那一遍降噪
    print(f'GROUPS {" ".join(files.groups)}', flush=True)
    return part


def sweep(folder):
    """清掉以前渲到一半被杀留下的临时目录（进程还在的不碰）。"""
    for fn in os.listdir(folder):
        pid = fn.removeprefix('.part-')
        if pid != fn and pid.isdigit() and gpu_lock.started(int(pid)) is None:
            shutil.rmtree(os.path.join(folder, fn), ignore_errors=True)


def render_frame(S, shot, files, part, f, a):
    sc, t = bpy.context.scene, f / shot['fps']
    sc.frame_set(f)
    if 'pre_render' in shot:
        shot['pre_render'](S, t)
    ev = shot['at'](S, t).get('exposure')
    if ev is not None and a.exposure is None:
        lib.set_exposure(ev)
    bpy.ops.render.render()
    for g, kind, path in files.of(f):
        if g is None:
            lib.save_result(path, kind, a.codec)
            continue
        src = os.path.join(part, f'{g}_{f:04d}.{kind}')
        if not os.path.exists(src) or not os.path.getsize(src):
            raise RuntimeError(f'灯光组 {g} 的第 {f} 帧没有写出来（磁盘满了，或没有写权限？）：{src}')
        os.makedirs(os.path.dirname(path), exist_ok=True)
        os.replace(src, path)


def lock_for(shot, a, n):
    """渲整段时占渲染锁；静帧、用处理器渲的不用占（--lock 强制占），没有要渲的更不用。"""
    if a.nolock or not n or not (a.lock or (not a.still and bpy.context.scene.cycles.device == 'GPU')):
        return contextlib.nullcontext()
    return gpu_lock.hold(f'Blender {shot["id"]} {n} 帧', gpu_lock.lock_path(lib.ROOT), None if a.lock_wait is None else a.lock_wait * 60)


def render_all(S, shot, files, a):
    frames = plan.frame_list(shot, a)
    os.makedirs(files.folder, exist_ok=True)
    sweep(files.folder)
    part = split_lights(S, shot, files, a)
    if not a.still:
        diff = plan.changed_settings(files, shot)
        if diff and not a.force:
            print(f'[注意] {files.folder} 里已有的帧是用别的设置渲的（{"；".join(diff)}）。要统一就加 --force 重渲，或换 --out', flush=True)
        write_camjson(S, shot, os.path.join(files.folder, 'cam.json'))
    todo = [f for f in frames if a.still or a.force or not files.done(f)]  # 已经渲好的帧跳过（中断后接着渲）
    t = time.time()
    if todo:
        nk, n = bake_all(S, shot, todo)
        print(f'KEYS {nk} frames, camera + {n} objects {time.time() - t:.1f}s', flush=True)
    spent = 0.0
    try:
        with lock_for(shot, a, len(todo)):
            for i, f in enumerate(todo):
                t = time.time()
                render_frame(S, shot, files, part, f, a)
                dt = time.time() - t
                spent += dt
                print(f'FRAME {f} t={f / shot["fps"]:.3f} {dt:.1f}s [{i + 1}/{len(todo)}]', flush=True)
                if not a.still:
                    plan.write_manifest(files, shot, a.scale)
    finally:
        if part:
            shutil.rmtree(part, ignore_errors=True)
    if not a.still:
        plan.write_manifest(files, shot, a.scale)
    print(f'DONE {shot["id"]}: {len(todo)} frames, {spent / max(len(todo), 1):.1f}s/frame → {files.folder}', flush=True)


def main():
    a = plan.parser(__doc__).parse_args(sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else [])
    P = lib.Project(lib.set_root(a.root))
    shots = load_shots(a.shots).SHOTS
    if a.list:
        for k, fn in shots.items():
            s = fn(P)
            print(f'SHOT {k}: {s["t0"]:.3f}–{s["t1"]:.3f} s')
        return
    sid = a.shot or next(iter(shots))
    if sid not in shots:
        raise SystemExit(f'镜头表里没有 {sid}，有的是：{"、".join(shots)}')
    shot = plan.read_shot(sid, shots[sid](P), a)
    S = build_scene(shot, P, a)
    files = plan_files(shot, a)
    if a.camjson:
        write_camjson(S, shot, os.path.join(files.folder, 'cam.json'))
    else:
        render_all(S, shot, files, a)


try:
    main()
except (SystemExit, KeyboardInterrupt):
    raise
except TimeoutError as e:  # 等不到渲染锁
    sys.exit(str(e))
except BaseException:
    traceback.print_exc()
    sys.exit(1)  # （不这样的话 Blender 照样退出 0，外面的脚本会以为渲完了）
