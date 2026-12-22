# 颜色：写 sRGB 十六进制，进 Blender 前转线性。不用 bpy。


def hexlin(h):
    h = h.lstrip('#')
    c = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return [x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c]


def rgba(h, a=1.0):
    return (*hexlin(h), a)
