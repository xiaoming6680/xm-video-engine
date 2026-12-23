# 镜头表怎么读、渲哪些帧、文件放哪、哪些已经渲好（render.py 用）。不用 bpy，普通 Python 也能测。
import argparse
import json
import os

from .songdata import frame_of

# 镜头 render 里能写的键：lib.setup_render 的参数，加上 dof、motion_steps（render.py 自己处理）
RENDER_KEYS = {'samples', 'threshold', 'min_samples', 'transparent', 'glass', 'mblur', 'shutter', 'view', 'linear', 'exposure', 'denoise',
               'device', 'haze', 'dof', 'motion_steps'}


def times(s):
    try:
        return [float(x) for x in s.split(',') if x.strip()]
    except ValueError:
        raise argparse.ArgumentTypeError(f'要写歌曲秒，逗号分开（3.2,4.5），不是 {s!r}') from None


def parser(doc):
    ap = argparse.ArgumentParser(prog='render.py --', description=doc, formatter_class=argparse.RawDescriptionHelpFormatter, allow_abbrev=False)
    g = ap.add_argument_group('渲哪个镜头')
    g.add_argument('--shots', default='shots_example', help='镜头表：模块名（先在 tools/blender/ 找，再在项目的 blender/ 找）或 .py 路径')
    g.add_argument('--shot', help='镜头名（默认表里的第一个）')
    g.add_argument('--list', action='store_true', help='列出镜头')
    g.add_argument('--root', help='项目根目录（默认当前目录，或引擎仓库）')
    g = ap.add_argument_group('渲哪些帧')
    g.add_argument('--still', type=times, default=[], help='只渲这几个歌曲时刻，PNG 写到 out/blender/<镜头>/（看图用）')
    g.add_argument('--from', dest='start', type=float, help='从这个歌曲秒开始（在镜头范围内）')
    g.add_argument('--to', dest='stop', type=float, help='到这个歌曲秒为止')
    g.add_argument('--every', type=int, default=1, help='每几帧渲一张')
    g.add_argument('--force', action='store_true', help='已经渲好的帧也重渲')
    g = ap.add_argument_group('画面（覆盖镜头表里的 render）')
    g.add_argument('--scale', type=int, default=100, help='分辨率百分比')
    g.add_argument('--samples', type=int, help='采样数')
    g.add_argument('--exposure', type=float, help='曝光（EV）')
    g.add_argument('--view', help='色调映射：Khronos PBR Neutral、AgX、Filmic、Standard')
    g.add_argument('--linear', action='store_true', default=None, help='不做色调映射，存场景线性值')
    g.add_argument('--shutter', type=float, help='快门几帧，以这一帧为中心；0 = 不要运动模糊')
    g.add_argument('--no-dof', dest='dof', action='store_false', default=None, help='不要景深')
    g.add_argument('--transparent', action='store_true', default=None, help='透明底')
    g.add_argument('--seed', type=int, help='固定噪声种子（默认随帧变）：同一帧换两个种子各渲一张，两张之差就是逐帧闪烁的上限')
    g.add_argument('--disable', type=lambda s: [x for x in s.split(',') if x], default=[], help='藏掉名字以这些开头的物体、灯，逗号分开')
    g = ap.add_argument_group('存成什么、存到哪')
    g.add_argument('--exr', action='store_true', help='半浮点 EXR（给引擎用：不出色带）；分灯光组、linear 的镜头默认就是它')
    g.add_argument('--png', action='store_true', help='同时也存一份 PNG')
    g.add_argument('--codec', choices=('ZIP', 'PIZ', 'DWAA'), default='ZIP', help='EXR 压缩')
    g.add_argument('--whole', action='store_true', help='分灯光组时也存合在一起的整图')
    g.add_argument('--out', help='输出目录（默认 assets/blender/<镜头>/；--scale 不是 100 或 --every > 1 时是 out/blender/<镜头>_preview/）')
    g.add_argument('--camjson', action='store_true', help='只写 cam.json，不渲')
    g.add_argument('--tag', default='', help='静帧文件名的后缀')
    g = ap.add_argument_group('显卡排队（约定见 tools/gpu_lock.py）')
    g.add_argument('--lock', action='store_true', help='渲静帧也占渲染锁（整段默认占，静帧默认不占）')
    g.add_argument('--nolock', action='store_true', help='不占渲染锁（确定没有别的渲染在用显卡）')
    g.add_argument('--lock-wait', type=float, metavar='分钟', help='等锁最多等多久，等不到就退出（默认一直等）')
    return ap


def parse(doc, argv):
    """解析命令行。--static-<名字> 是镜头表自己读的开关（它的模块直接看 sys.argv），这里不认识，提一句就放过；别的写错了照样报错。"""
    ap = parser(doc)
    a, extra = ap.parse_known_args(argv)
    own = [x for x in extra if x.startswith('--static-')]
    if len(own) < len(extra):
        ap.error(f'不认识的参数：{" ".join(x for x in extra if x not in own)}')
    if own:
        print(f'[注意] {" ".join(own)} 不是 render.py 的参数，忽略了（镜头表自己会从 sys.argv 读的话照样有效）', flush=True)
    return a


# ------------------------------------------------------------------ 镜头

def read_shot(sid, raw, a):
    """镜头表返回的 dict → 补上默认值、套上命令行的覆盖、检查过的 dict。"""
    shot = {'fps': 60, 'res': (1920, 1080), 'groups': None, 'whole': False, **raw, 'id': sid}  # （目录、文件名都用镜头表里的键）
    bad = [k for k in ('t0', 't1', 'build', 'at') if k not in shot]
    if bad:
        raise SystemExit(f'镜头 {sid} 缺 {"、".join(bad)}')
    if not shot['t1'] > shot['t0']:
        raise SystemExit(f'镜头 {sid} 的 t1（{shot["t1"]}）要大于 t0（{shot["t0"]}）')
    if int(shot['fps']) != shot['fps'] or shot['fps'] < 1:
        raise SystemExit(f'镜头 {sid} 的 fps 要是正整数，不是 {shot["fps"]}')
    if len(shot['res']) != 2 or min(shot['res']) < 1:
        raise SystemExit(f'镜头 {sid} 的 res 要写 (宽, 高)，不是 {shot["res"]}')
    ro = {'mblur': True, 'shutter': 0.5, 'view': 'Khronos PBR Neutral', 'exposure': 0.0, 'linear': False, 'transparent': False, 'denoise': True, 'haze': None, 'dof': True,
          'motion_steps': 1, **shot.get('render', {})}
    bad = sorted(set(ro) - RENDER_KEYS)
    if bad:
        raise SystemExit(f'镜头 {sid} 的 render 里不认识 {"、".join(bad)}，能写的有：{"、".join(sorted(RENDER_KEYS))}')
    for k in ('samples', 'exposure', 'view', 'linear', 'shutter', 'dof', 'transparent'):
        if getattr(a, k) is not None:
            ro[k] = getattr(a, k)
    if a.shutter:
        ro['mblur'] = True
    if ro['shutter'] < 0 or not 1 <= ro['motion_steps'] <= 7:
        raise SystemExit(f'镜头 {sid}：shutter 不能是负的，motion_steps 是 1 到 7')
    ro['mblur'] = bool(ro['mblur'] and ro['shutter'] > 0)
    shot['render'] = ro
    return shot


def frame_list(shot, a):
    """要渲的帧号（歌曲帧号，镜头的 fps）。"""
    fps = shot['fps']
    if a.still:
        return [frame_of(t, fps) for t in a.still]
    lo, hi = frame_of(shot['t0'], fps), frame_of(shot['t1'], fps)
    if a.start is not None:
        lo = max(lo, frame_of(a.start, fps))
    if a.stop is not None:
        hi = min(hi, frame_of(a.stop, fps))
    out = list(range(lo, hi + 1, max(1, a.every)))
    if not out:
        raise SystemExit(f'没有要渲的帧：镜头在 {shot["t0"]:.3f}–{shot["t1"]:.3f} 秒，--from / --to 不在里面')
    return out


def key_times(frames, shutter, steps=1):
    """打关键帧的时刻（帧，带小数）：每帧快门开、中、关三处，steps 每加 1 中间再对半分一次（和 Cycles 的运动步数一致，运动模糊
    只在这几处取位置，之间走直线）。首尾各多一帧。镜头里按这一帧自己的画面（round(t·fps)）决定的切点，就不会被插值拖过去、糊成两个画面。"""
    n = 2 ** (steps - 1)
    offs = [shutter / 2 * j / n for j in range(-n, n + 1)] if shutter > 0 else [0.0]
    return sorted({float(min(frames) - 1), float(max(frames) + 1)} | {f + d for f in frames for d in offs})


# ------------------------------------------------------------------ 文件

def dump_json(path, data, **kw):
    """先写临时文件再改名：读的人不会看到半个文件。"""
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path + '.tmp', 'w', encoding='utf-8') as fh:
        json.dump(data, fh, ensure_ascii=False, **kw)
    os.replace(path + '.tmp', path)


class Files:
    """一个镜头的帧存到哪里：整图 <目录>/<帧号>.<格式>，灯光组 <目录>/<组>/<帧号>.<格式>；
    静帧（still = 文件名开头）是 <目录>/<开头>_<秒>[_<组>].<格式>。"""

    def __init__(self, folder, kinds, groups=(), whole=True, still='', fps=60):
        self.folder, self.kinds, self.groups = os.path.abspath(folder), list(kinds), list(groups)
        self.whole, self.still, self.fps = whole, still, fps

    def path(self, f, kind, group=None):
        if self.still:
            return os.path.join(self.folder, f'{self.still}_{f / self.fps:.3f}{"_" + group if group else ""}.{kind}')
        return os.path.join(self.folder, *([group] if group else []), f'{f:04d}.{kind}')

    def of(self, f):
        """这一帧的全部文件：[(组名或 None, 格式, 路径)]。"""
        return [(g, k, self.path(f, k, g)) for g in ([None] if self.whole else []) + self.groups for k in self.kinds]

    def done(self, f):
        """这一帧的文件都在（中断后接着渲就跳过它）。"""
        return all(os.path.exists(p) for _, _, p in self.of(f))


def scan(folder):
    """目录里的序列帧：{格式: {帧号, …}}。"""
    got = {}
    for fn in os.listdir(folder) if os.path.isdir(folder) else ():
        stem, ext = os.path.splitext(fn)
        if stem.isdigit() and ext in ('.png', '.exr'):
            got.setdefault(ext[1:], set()).add(int(stem))
    return got


def _span(frames):
    fs = sorted(frames)
    return {'first': fs[0], 'last': fs[-1], 'count': len(fs), 'missing': [f for f in range(fs[0], fs[-1] + 1) if f not in frames][:200]}


def write_manifest(files, shot, pct):
    """frames.json：这个目录里已经渲好的帧（引擎按它定 first / last），整图是不是线性值、要哪种色调映射，有哪些灯光组，用什么设置渲的。"""
    res = shot['res']
    data = {'shot': shot['id'], 'fps': shot['fps'], 't0': shot['t0'], 't1': shot['t1'], 'res': [res[0] * pct // 100, res[1] * pct // 100],
            'linear': shot['render']['linear'], 'view': shot['render']['view'], 'formats': {k: _span(v) for k, v in scan(files.folder).items()}}
    if files.groups:
        per = [scan(os.path.join(files.folder, g)) for g in files.groups]
        both = {k: set.intersection(*[p.get(k, set()) for p in per]) for k in ('exr', 'png')}  # 每组都有的帧才算渲好
        data['groups'] = {'names': files.groups, 'formats': {k: _span(v) for k, v in both.items() if v}}
    data['settings'] = settings(shot, files)
    dump_json(os.path.join(files.folder, 'frames.json'), data)


def settings(shot, files):
    """影响画面的设置，记进 frames.json。"""
    return {**{k: v for k, v in shot['render'].items() if k != 'device'}, 'groups': files.groups}


def changed_settings(files, shot):
    """目录里已有的帧和这次的设置不一样的地方：['samples 64 → 128', …]；没有旧帧就是空的。"""
    try:
        with open(os.path.join(files.folder, 'frames.json'), encoding='utf-8') as fh:
            old = json.load(fh).get('settings')
    except (FileNotFoundError, json.JSONDecodeError):
        return []
    now = json.loads(json.dumps(settings(shot, files)))
    return [f'{k} {old.get(k)} → {now.get(k)}' for k in sorted({*old, *now}) if old.get(k) != now.get(k)] if old else []
