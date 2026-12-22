# 渲染设置和存文件：Cycles、显卡、降噪、运动模糊、透明底，PNG / EXR。
import os

import bpy

from .comp import tone_compositor


def pick_device(want=None):
    """GPU：OPTIX > CUDA > CPU（环境变量 BLENDER_DEVICE 可指定）。"""
    want = want or os.environ.get('BLENDER_DEVICE')
    prefs = bpy.context.preferences.addons['cycles'].preferences
    for dev in ([want] if want else ['OPTIX', 'CUDA', 'HIP', 'METAL', 'ONEAPI']):
        try:
            prefs.compute_device_type = dev
        except TypeError:
            continue
        prefs.get_devices()
        hits = [d for d in prefs.devices if d.type == dev]
        if hits:
            for d in prefs.devices:
                d.use = d.type == dev
            bpy.context.scene.cycles.device = 'GPU'
            return dev
    bpy.context.scene.cycles.device = 'CPU'
    return 'CPU'


def setup_render(fps=60, res=(1920, 1080), pct=100, samples=128, threshold=0.01, min_samples=32, transparent=False, glass=False,
                 mblur=True, shutter=0.5, view='Khronos PBR Neutral', linear=False, exposure=0.0, denoise=True, device=None, haze=None):
    """Cycles + GPU + OIDN（带反照率和法线，ACCURATE 预滤波：比只给 RGB 的逐帧去噪稳，不容易闪）。
      mblur、shutter  运动模糊：快门按帧算，0.5 = 半帧、以这一帧为中心（和引擎导出的默认 --shutter 0.5 一致）；mblur=False 关掉
      transparent     透明底（没有东西的地方透出合成里的后景）；glass=True 玻璃后面也透（粗糙度 0.1 以下的才算透明）
      view、linear    色调映射（Khronos PBR Neutral / AgX / Filmic / Standard）；linear=True 不映射，存场景线性值
      haze            深度雾 dict(color, start, depth, amount)
    玻璃叠好几层时厚处会发黑，在 build 里把 scene.cycles 的 transmission_bounces、transparent_max_bounces 调到 16 上下。"""
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    dev = pick_device(device)
    sc.render.resolution_x, sc.render.resolution_y = res
    sc.render.resolution_percentage = pct
    sc.render.fps = fps
    cy = sc.cycles
    cy.samples = samples
    cy.use_adaptive_sampling = True
    cy.adaptive_threshold = threshold
    cy.adaptive_min_samples = min_samples
    cy.use_denoising = denoise
    if denoise:
        cy.denoiser = 'OPENIMAGEDENOISE'
        cy.denoising_input_passes = 'RGB_ALBEDO_NORMAL'
        cy.denoising_prefilter = 'ACCURATE'
        for k, v in (('denoising_quality', 'HIGH'), ('denoising_use_gpu', dev != 'CPU')):
            try:
                setattr(cy, k, v)
            except (AttributeError, TypeError):
                pass
    # 种子随帧变：固定种子在镜头移动时像糊在镜头上的脏点；采样够了逐帧变化的残余噪声看不出来
    cy.use_animated_seed = True
    cy.max_bounces = 8
    cy.diffuse_bounces = 3
    cy.glossy_bounces = 4
    cy.transmission_bounces = 8
    cy.transparent_max_bounces = 8
    cy.volume_bounces = 0
    cy.caustics_reflective = False
    cy.caustics_refractive = False
    cy.sample_clamp_indirect = 6.0
    cy.blur_glossy = 0.8
    cy.filter_width = 1.5
    sc.render.film_transparent = transparent
    cy.film_transparent_glass = glass
    sc.render.use_motion_blur = mblur
    sc.render.motion_blur_shutter = shutter
    sc.render.motion_blur_position = 'CENTER'
    sc.render.dither_intensity = 1.0
    sc.render.use_persistent_data = True
    sc.display_settings.display_device = 'sRGB'
    sc.view_settings.view_transform = 'Standard'
    sc.view_settings.look = 'None'
    sc.view_settings.exposure = 0.0
    sc.view_settings.gamma = 1.0
    sc.render.compositor_device = sc.render.compositor_denoise_device = 'CPU' if dev == 'CPU' else 'GPU'
    tone_compositor(sc, view, exposure, haze, linear)
    out_png(sc)
    return sc


def out_png(sc, depth='8'):
    """8 位 PNG 带抖动（看图、预览用）；16 位进浏览器也会被解成 8 位，给引擎用 EXR。"""
    s = sc.render.image_settings
    s.file_format = 'PNG'
    s.color_mode = 'RGBA' if sc.render.film_transparent else 'RGB'
    s.color_depth = depth
    s.compression = 15


def out_exr(sc, codec='ZIP'):
    """半浮点 EXR（无损 ZIP，引擎的 EXRLoader 解得快；要小一点用 DWAA，有损）。"""
    s = sc.render.image_settings
    s.file_format = 'OPEN_EXR'
    s.color_mode = 'RGBA' if sc.render.film_transparent else 'RGB'
    s.color_depth = '16'
    s.exr_codec = codec


def save_result(path, kind='png', codec='ZIP'):
    """把刚渲完的结果存成 png / exr（先写临时文件再改名：中途被杀不会留下半张图）。"""
    sc = bpy.context.scene
    out_exr(sc, codec) if kind == 'exr' else out_png(sc)
    tmp = path + '.tmp.' + kind
    bpy.data.images['Render Result'].save_render(tmp, scene=sc)
    os.replace(tmp, path)


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    import addon_utils
    addon_utils.enable('cycles', default_set=True)
    bpy.context.preferences.edit.keyframe_new_interpolation_type = 'LINEAR'
