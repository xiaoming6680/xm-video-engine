# 逐帧关键帧：整段一次写进 F 曲线（运动模糊在关键帧之间取位置），节点插槽按帧换值、随时间走。
import bpy


def bake(idb, path, frames, values, index=-1, interp='LINEAR'):
    """给 idb（物体 / 相机数据 / 灯数据）的 path 一次写入整段关键帧：frames[i] 帧的值是 values[i]（数，或每个分量一组）。
    直接写 F 曲线（5.x 的分层动作），几千个物体也快；线性插值，子帧（运动模糊）在相邻两帧间取。"""
    from bpy_extras import anim_utils
    ad = idb.animation_data or idb.animation_data_create()
    if ad.action is None:
        act = bpy.data.actions.new(f'{idb.name}_act')
        ad.action = act
        if ad.action_slot is None:
            ad.action_slot = act.slots.new(id_type=idb.id_type, name=idb.name)
    cb = anim_utils.action_ensure_channelbag_for_slot(ad.action, ad.action_slot)
    vals = list(values)
    comps = len(vals[0]) if hasattr(vals[0], '__len__') else 0
    idxs = range(comps) if comps else [max(index, 0)]
    kind = {'CONSTANT': 0, 'LINEAR': 1, 'BEZIER': 2}[interp]
    for k, ci in enumerate(idxs):
        fc = cb.fcurves.find(path, index=ci) or cb.fcurves.new(path, index=ci)
        fc.keyframe_points.clear()
        n = len(frames)
        fc.keyframe_points.add(n)
        co = [0.0] * (2 * n)
        for i, f in enumerate(frames):
            co[2 * i] = float(f)
            co[2 * i + 1] = float(vals[i][k] if comps else vals[i])
        fc.keyframe_points.foreach_set('co', co)
        fc.keyframe_points.foreach_set('interpolation', [kind] * n)
        fc.update()


def held_keys(sock, keys):
    """材质 / world 节点插槽的值按帧换：keys = [(帧, 值), …]（值是数，或颜色这类一组数），每个值从那一帧前半帧起保持
    （CONSTANT），整段快门看到同一个值，下一个关键帧之前不变。帧号用镜头的 fps（lib.frame_of(t, fps)）。
    坑：Blender 5 给节点插槽 keyframe_insert 时不认 preferences.edit.keyframe_new_interpolation_type（clear_scene 设的
    LINEAR 也没用），插出来是 Bezier：值从第 0 帧起就在慢慢往下一个关键帧滑（该在切点才暗的反光，提前好几秒就开始变暗）。
    所以插完要到 action 的 F 曲线上把插值改成 CONSTANT：5.x 是分层 action（layers → strips → channelbags → fcurves），
    旧版是 action.fcurves。"""
    for f, v in keys:
        sock.default_value = v
        sock.keyframe_insert('default_value', frame=f - 0.5)
    path, act = sock.path_from_id('default_value'), sock.id_data.animation_data.action
    try:
        fcs = list(act.fcurves)
    except AttributeError:
        fcs = [fc for ly in act.layers for st in ly.strips for cb in st.channelbags for fc in cb.fcurves]
    for fc in fcs:
        if fc.data_path == path:
            for k in fc.keyframe_points:
                k.interpolation = 'CONSTANT'
            fc.update()


def drive_time(sock, rate, offset=0.0, fps=None):
    """节点插槽随时间连续走：值 = offset + 歌曲秒 × rate（驱动器表达式按当前帧算，含运动模糊的子帧）。
    fps 默认取场景的（setup_render 设好以后再调）。"""
    sc = bpy.context.scene
    fps = fps or sc.render.fps / sc.render.fps_base
    fc = sock.driver_add('default_value')
    fc.driver.type = 'SCRIPTED'
    fc.driver.expression = f'{offset} + frame / {fps} * {rate}'
    return fc
