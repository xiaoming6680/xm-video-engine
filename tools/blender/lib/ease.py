# 缓动和插值：都是时间的闭式函数（没有模拟状态），任意一帧能单独算。不用 bpy。
import math


def clamp01(x):
    return max(0.0, min(1.0, x))


def smoothstep(e0, e1, x):
    t = clamp01((x - e0) / (e1 - e0))
    return t * t * (3 - 2 * t)


def lerp(a, b, t):
    return a + (b - a) * t


def ease_io(x):
    x = clamp01(x)
    return 4 * x ** 3 if x < 0.5 else 1 - (-2 * x + 2) ** 3 / 2


def ease_out(x):
    x = clamp01(x)
    return 1 - (1 - x) ** 3


def ease_in(x):
    x = clamp01(x)
    return x ** 3


def expo_out(x, k=7.2):
    """长尾减速：k = 7.2 时前 20% 的时间走完 80% 的路（04-3d-render 的推镜头）。"""
    return 1 - (1 - clamp01(x)) ** k


def linear(x):
    return clamp01(x)


def damped(t, hz=3.0, decay=0.15):
    """t ≥ 0 起振的衰减余弦（1 → 0）：落地后的弹、压扁回弹。t < 0 为 0。"""
    if t < 0:
        return 0.0
    return math.exp(-t / decay) * math.cos(2 * math.pi * hz * t)


def keys(t, ks):
    """分段关键帧插值：ks = [(t, value, ease?)]，ease 是进入这一键的那段的缓动（默认 ease_io，和引擎 util.keys 一样）；
    value 可以是数、元组或 Vector。"""
    if t <= ks[0][0]:
        return ks[0][1]
    for (t0, v0, *_), (t1, v1, *e) in zip(ks, ks[1:]):
        if t <= t1:
            u = (t - t0) / (t1 - t0) if t1 > t0 else 1
            u = (e[0] if e else ease_io)(u)
            if hasattr(v0, 'lerp'):  # Vector
                return v0.lerp(type(v0)(v1), u)
            if isinstance(v0, (tuple, list)):
                return type(v0)(a + (b - a) * u for a, b in zip(v0, v1))
            return v0 + (v1 - v0) * u
    return ks[-1][1]


def hash01(*xs):
    """带种子的无状态随机（0..1），和顺序无关。"""
    h = 2166136261
    for x in xs:
        h ^= int(x * 1000003) & 0xFFFFFFFF
        h = (h * 16777619) & 0xFFFFFFFF
    h ^= h >> 13
    h = (h * 0x5bd1e995) & 0xFFFFFFFF
    h ^= h >> 15
    return h / 4294967296.0
