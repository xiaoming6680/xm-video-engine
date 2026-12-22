# 几何：带倒角的基本体、板、字、软管、无缝影棚背景。单位米，Z 轴向上。
import math

import bmesh
import bpy
from mathutils import Matrix, Vector


def link(ob, coll=None):
    (coll or bpy.context.scene.collection).objects.link(ob)
    return ob


def mesh_from_bm(name, bm, mats=()):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for mt in mats:
        me.materials.append(mt)
    return link(bpy.data.objects.new(name, me))


def bevel(ob, width, segments=3, limit='ANGLE'):
    md = ob.modifiers.new('bevel', 'BEVEL')
    md.width = width
    md.segments = segments
    md.limit_method = limit
    md.harden_normals = False
    return md


def smooth(ob, angle=40):
    for p in ob.data.polygons:
        p.use_smooth = True
    try:
        ob.modifiers.new('ws', 'WEIGHTED_NORMAL')
    except Exception:
        pass
    return ob


def box(name, size, loc=(0, 0, 0), mat=None, bev=0.0, seg=3, rot=(0, 0, 0), parent=None):
    """size = (x, y, z) 全尺寸，loc = 中心。"""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=Vector(size), verts=bm.verts)
    ob = mesh_from_bm(name, bm, [mat] if mat else [])
    ob.location = loc
    ob.rotation_euler = rot
    if bev > 0:
        bevel(ob, bev, seg)
        smooth(ob)
    if parent:
        ob.parent = parent
    return ob


def cyl(name, r, h, loc=(0, 0, 0), mat=None, verts=48, rot=(0, 0, 0), bev=0.0, seg=3, r2=None, parent=None):
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=verts, radius1=r, radius2=r if r2 is None else r2, depth=h)
    ob = mesh_from_bm(name, bm, [mat] if mat else [])
    ob.location = loc
    ob.rotation_euler = rot
    for p in ob.data.polygons:
        p.use_smooth = True
    if bev > 0:
        bevel(ob, bev, seg)
    if parent:
        ob.parent = parent
    return ob


def sphere_mesh(name, r, seg=48, rings=24, mat=None):
    """只建网格（不放进场景）：成百上千个小球共用一份网格。"""
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=seg, v_segments=rings, radius=r)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for p in me.polygons:
        p.use_smooth = True
    if mat:
        me.materials.append(mat)
    return me


def instance(name, data, loc=(0, 0, 0), scale=1.0, coll=None):
    """共用一份网格的物体（linked duplicate）。"""
    ob = link(bpy.data.objects.new(name, data), coll)
    ob.location = loc
    ob.scale = (scale, scale, scale) if isinstance(scale, (int, float)) else scale
    return ob


def rounded_slab(name, w, h, d, r, loc=(0, 0, 0), mat=None, seg=8, bev=0.0, rot=(0, 0, 0), parent=None):
    """圆角矩形板（手机、立牌底座）：XY 平面上 w×h、圆角 r，沿 Z 厚 d，底面在 z=0。"""
    bm = bmesh.new()
    pts = []
    for cx, cy, a0 in ((w / 2 - r, h / 2 - r, 0), (-w / 2 + r, h / 2 - r, 90), (-w / 2 + r, -h / 2 + r, 180), (w / 2 - r, -h / 2 + r, 270)):
        for k in range(seg + 1):
            a = math.radians(a0 + 90 * k / seg)
            pts.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    vs = [bm.verts.new((x, y, 0)) for x, y in pts]
    f = bm.faces.new(vs)
    ext = bmesh.ops.extrude_face_region(bm, geom=[f])
    top = [e for e in ext['geom'] if isinstance(e, bmesh.types.BMVert)]
    bmesh.ops.translate(bm, vec=(0, 0, d), verts=top)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    ob = mesh_from_bm(name, bm, [mat] if mat else [])
    ob.location = loc
    ob.rotation_euler = rot
    if bev > 0:
        bevel(ob, bev, 3)
    smooth(ob)
    if parent:
        ob.parent = parent
    return ob


def plane(name, w, h, loc=(0, 0, 0), mat=None, rot=(0, 0, 0), parent=None):
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=0.5)
    bmesh.ops.scale(bm, vec=Vector((w, h, 1)), verts=bm.verts)
    ob = mesh_from_bm(name, bm, [mat] if mat else [])
    # UV 0..1
    ob.data.uv_layers.new(name='UVMap')
    uv = ob.data.uv_layers['UVMap'].data
    for poly in ob.data.polygons:
        for li in poly.loop_indices:
            v = ob.data.vertices[ob.data.loops[li].vertex_index].co
            uv[li].uv = (v.x / w + 0.5, v.y / h + 0.5)
    ob.location = loc
    ob.rotation_euler = rot
    if parent:
        ob.parent = parent
    return ob


def cyc(name, mat=None, width=80.0, y_near=-30.0, y_wall=14.0, radius=5.0, top=30.0, z=0.0):
    """无缝影棚背景：地面沿 +Y 延伸，在 y_wall 处以半径 radius 弯成竖墙（看不到地平线和墙角）。"""
    prof = [(y, z) for y in [y_near + (y_wall - y_near) * i / 40 for i in range(41)]]
    for k in range(1, 28):
        a = (math.pi / 2) * k / 27
        prof.append((y_wall + radius * math.sin(a), z + radius * (1 - math.cos(a))))
    for k in range(1, 10):
        prof.append((y_wall + radius, z + radius + (top - radius) * k / 9))
    xs = [-width / 2 + width * i / 40 for i in range(41)]
    bm = bmesh.new()
    grid = [[bm.verts.new((x, y, zz)) for (y, zz) in prof] for x in xs]
    for i in range(len(xs) - 1):
        for j in range(len(prof) - 1):
            bm.faces.new((grid[i][j], grid[i + 1][j], grid[i + 1][j + 1], grid[i][j + 1]))
    ob = mesh_from_bm(name, bm, [mat] if mat else [])
    for p in ob.data.polygons:
        p.use_smooth = True
    return ob


def text_mesh(name, text, font, size=1.0, extrude=0.1, bevel_depth=0.06, offset=None, res=6, mat=None, stand=True,
              remesh=0.0, smooth_iter=0):
    """字 → 网格对象，原点在底边中心。stand=True 时立起来（字面朝 −Y，字头朝 +Z，看的人在 −Y 那边）。
    圆角字母：倒角接近笔画半宽、offset 取负的倒角（外轮廓不变胖），笔画截面就接近圆管；remesh > 0 再体素重建 + 平滑，鼓一点。"""
    cu = bpy.data.curves.new(name + '_cu', 'FONT')
    cu.body = text
    cu.font = bpy.data.fonts.load(font, check_existing=True)
    cu.size = size
    cu.extrude = extrude
    cu.bevel_depth = bevel_depth
    cu.bevel_resolution = res
    cu.offset = -bevel_depth if offset is None else offset
    cu.resolution_u = 24
    tmp = link(bpy.data.objects.new(name + '_tmp', cu))
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(tmp.evaluated_get(dg))
    bpy.data.objects.remove(tmp)
    bpy.data.curves.remove(cu)
    me.name = name
    if stand:
        me.transform(Matrix.Rotation(math.radians(90), 4, 'X'))
    xs = [v.co.x for v in me.vertices]
    ys = [v.co.y for v in me.vertices]
    zs = [v.co.z for v in me.vertices]
    me.transform(Matrix.Translation((-(min(xs) + max(xs)) / 2, -(min(ys) + max(ys)) / 2, -min(zs))))
    ob = link(bpy.data.objects.new(name, me))
    if mat:
        me.materials.append(mat)
    if remesh > 0:
        md = ob.modifiers.new('remesh', 'REMESH')
        md.mode = 'VOXEL'
        md.voxel_size = remesh
        md.use_smooth_shade = True
    if smooth_iter:
        md = ob.modifiers.new('smooth', 'CORRECTIVE_SMOOTH')
        md.iterations = smooth_iter
        md.smooth_type = 'LENGTH_WEIGHTED'
        md.use_only_smooth = True
    for p in me.polygons:
        p.use_smooth = True
    ob['size'] = (max(xs) - min(xs), max(ys) - min(ys), max(zs) - min(zs))
    return ob


def curve_tube(name, pts, radius, mat=None, res=12, bevel_res=6):
    """穿过一串点的软管（数据线）。"""
    cd = bpy.data.curves.new(name, 'CURVE')
    cd.dimensions = '3D'
    cd.resolution_u = res
    cd.bevel_depth = radius
    cd.bevel_resolution = bevel_res
    sp = cd.splines.new('NURBS')
    sp.points.add(len(pts) - 1)
    for p, c in zip(sp.points, pts):
        p.co = (*c, 1)
    sp.use_endpoint_u = True
    sp.order_u = 4
    ob = link(bpy.data.objects.new(name, cd))
    if mat:
        cd.materials.append(mat)
    return ob
