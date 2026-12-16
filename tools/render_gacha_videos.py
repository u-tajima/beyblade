"""
Blender 5.3 EEVEE でスマホ縦画面（360x640 / 30fps / 2.4秒）の
3D ガチャ演出動画（H.264 MP4）をレアリティ帯別に3本レンダリングするスクリプト。

出力先:
- public/videos/gacha_std.mp4  (N / R: クールスチール × サファイアブルー)
- public/videos/gacha_sr.mp4   (SR: オブシディアン × アメジストバイオレット)
- public/videos/gacha_ssr.mp4  (SSR: シャンパンゴールド × ブリリアントフレア)
"""

import math
import os
import bpy
import bmesh
from mathutils import Euler, Vector

PROJECT_ROOT = r"c:\Users\tajim\projects\beyblade"
VIDEOS_DIR = os.path.join(PROJECT_ROOT, "public", "videos")


def srgb_to_linear(c: float) -> float:
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def col(r: float, g: float, b: float, a: float = 1.0):
    return (srgb_to_linear(r), srgb_to_linear(g), srgb_to_linear(b), a)


def clear_scene():
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)
    for mesh in list(bpy.data.meshes):
        bpy.data.meshes.remove(mesh, do_unlink=True)
    for mat in list(bpy.data.materials):
        bpy.data.materials.remove(mat, do_unlink=True)
    for cam in list(bpy.data.cameras):
        bpy.data.cameras.remove(cam, do_unlink=True)
    for lgt in list(bpy.data.lights):
        bpy.data.lights.remove(lgt, do_unlink=True)


def make_metal_mat(name: str, base_rgba, metallic=0.88, roughness=0.26, coat=0.22):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = base_rgba
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    if "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = coat
    return mat


def make_emissive_mat(name: str, emit_rgba, strength=6.0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    em = nt.nodes.new("ShaderNodeEmission")
    em.inputs["Color"].default_value = emit_rgba
    em.inputs["Strength"].default_value = strength
    nt.links.new(em.outputs["Emission"], out.inputs["Surface"])
    return mat, em


def build_gear_ring_obj(name: str, r_in: float, r_out: float, h: float,
                        teeth: int, tooth_len: float, mat, segs=48):
    bm = bmesh.new()
    # 主リング
    top_in, top_out, bot_in, bot_out = [], [], [], []
    hz = h * 0.5
    for i in range(segs):
        a = (2.0 * math.pi * i) / segs
        ca, sa = math.cos(a), math.sin(a)
        top_in.append(bm.verts.new((ca * r_in, sa * r_in, hz)))
        top_out.append(bm.verts.new((ca * r_out, sa * r_out, hz)))
        bot_in.append(bm.verts.new((ca * r_in, sa * r_in, -hz)))
        bot_out.append(bm.verts.new((ca * r_out, sa * r_out, -hz)))
    for i in range(segs):
        ni = (i + 1) % segs
        bm.faces.new((top_in[i], top_out[i], top_out[ni], top_in[ni]))
        bm.faces.new((bot_out[i], bot_in[i], bot_in[ni], bot_out[ni]))
        bm.faces.new((top_out[i], bot_out[i], bot_out[ni], top_out[ni]))
        bm.faces.new((bot_in[i], top_in[i], top_in[ni], bot_in[ni]))

    # ギヤ歯
    if teeth > 0 and tooth_len > 0:
        for k in range(teeth):
            a = (2.0 * math.pi * k) / teeth
            da = (math.pi / teeth) * 0.42
            r0 = r_out - 0.02
            r1 = r_out + tooth_len
            pts = [
                (math.cos(a - da) * r0, math.sin(a - da) * r0),
                (math.cos(a - da * 0.72) * r1, math.sin(a - da * 0.72) * r1),
                (math.cos(a + da * 0.72) * r1, math.sin(a + da * 0.72) * r1),
                (math.cos(a + da) * r0, math.sin(a + da) * r0),
            ]
            vb = [bm.verts.new((p[0], p[1], -hz * 0.85)) for p in pts]
            vt = [bm.verts.new((p[0], p[1], hz * 0.85)) for p in pts]
            bm.faces.new((vt[0], vt[1], vt[2], vt[3]))
            bm.faces.new((vb[3], vb[2], vb[1], vb[0]))
            for j in range(4):
                nj = (j + 1) % 4
                bm.faces.new((vt[j], vb[j], vb[nj], vt[nj]))

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name + "_Mesh")
    bm.to_mesh(mesh)
    bm.free()
    mesh.polygons.foreach_set("use_smooth", [False] * len(mesh.polygons))
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(mat)
    return obj


def build_diamond_core(name: str, radius: float, height: float, mat):
    bm = bmesh.new()
    sides = 8
    v_top = bm.verts.new((0, 0, height * 0.56))
    v_bot = bm.verts.new((0, 0, -height * 0.56))
    mid_top = []
    mid_bot = []
    for i in range(sides):
        a = (2.0 * math.pi * i) / sides
        mid_top.append(bm.verts.new((math.cos(a) * radius * 0.82, math.sin(a) * radius * 0.82, height * 0.16)))
        mid_bot.append(bm.verts.new((math.cos(a) * radius, math.sin(a) * radius, -height * 0.08)))
    for i in range(sides):
        ni = (i + 1) % sides
        bm.faces.new((v_top, mid_top[i], mid_top[ni]))
        bm.faces.new((mid_top[i], mid_bot[i], mid_bot[ni], mid_top[ni]))
        bm.faces.new((v_bot, mid_bot[ni], mid_bot[i]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name + "_Mesh")
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(mat)
    return obj


def build_box_obj(name: str, sx: float, sy: float, sz: float, mat):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=(sx, sy, sz), verts=bm.verts)
    bmesh.ops.bevel(bm, geom=list(bm.edges), offset=min(sx, sy, sz) * 0.12, segments=2, affect="EDGES")
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name + "_Mesh")
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(mat)
    return obj


def render_tier_video(tier_id: str, config: dict):
    clear_scene()
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = 360
    scene.render.resolution_y = 640
    scene.render.resolution_percentage = 100
    scene.render.fps = 30
    scene.frame_start = 1
    scene.frame_end = 72
    scene.render.film_transparent = False
    if hasattr(scene.eevee, "taa_render_samples"):
        scene.eevee.taa_render_samples = 16

    try:
        scene.view_settings.view_transform = "AgX"
        scene.view_settings.look = "AgX - Medium High Contrast"
    except Exception:
        scene.view_settings.view_transform = "Standard"
    scene.view_settings.exposure = 0.25

    # MP4 / H.264 出力設定（Blender 5.x media_type='VIDEO'）
    img = scene.render.image_settings
    if hasattr(img, "media_type"):
        img.media_type = "VIDEO"
    else:
        img.file_format = "FFMPEG"
    scene.render.ffmpeg.format = "MPEG4"
    scene.render.ffmpeg.codec = "H264"
    scene.render.ffmpeg.constant_rate_factor = "MEDIUM"
    scene.render.ffmpeg.ffmpeg_preset = "GOOD"
    scene.render.ffmpeg.audio_codec = "NONE"

    # ダークスタジオワールド
    if scene.world is None:
        scene.world = bpy.data.worlds.new("ForgeWorld")
    world = scene.world
    world.use_nodes = True
    wnt = world.node_tree
    wnt.nodes.clear()
    wout = wnt.nodes.new("ShaderNodeOutputWorld")
    wbg = wnt.nodes.new("ShaderNodeBackground")
    wbg.inputs["Color"].default_value = col(0.03, 0.05, 0.09)
    wbg.inputs["Strength"].default_value = 0.85
    wnt.links.new(wbg.outputs["Background"], wout.inputs["Surface"])

    # マテリアル群
    mat_dark = make_metal_mat("Mat_DarkTitanium", col(0.10, 0.12, 0.16), metallic=0.88, roughness=0.32)
    mat_steel = make_metal_mat("Mat_Steel", config["metal_col"], metallic=0.90, roughness=0.24)
    mat_trim = make_metal_mat("Mat_Trim", config["trim_col"], metallic=0.92, roughness=0.20)
    mat_core_emit, em_core = make_emissive_mat("Mat_CoreEmit", config["emit_col"], strength=4.0)
    mat_slit_emit, em_slit = make_emissive_mat("Mat_SlitEmit", config["slit_col"], strength=3.0)
    mat_flash_emit, em_flash = make_emissive_mat("Mat_FlashEmit", config["flash_col"], strength=0.0)

    # 1. 背景チャンバー台座＆縦リブ柱（重厚な金属空間）
    base_ring = build_gear_ring_obj("ChamberFloor", 0.55, 3.8, 0.25, 0, 0, mat_dark, segs=48)
    base_ring.location = (0, 0, -1.15)
    for k in range(6):
        a = (2.0 * math.pi * k) / 6.0
        pillar = build_box_obj(f"Pillar_{k}", 0.36, 0.52, 7.6, mat_dark)
        pillar.location = (math.cos(a) * 6.4, math.sin(a) * 6.4, 1.6)
        pillar.rotation_euler = (0, 0, a)
        slit = build_box_obj(f"PillarSlit_{k}", 0.08, 0.10, 6.8, mat_slit_emit)
        slit.location = (math.cos(a) * 6.08, math.sin(a) * 6.08, 1.6)
        slit.rotation_euler = (0, 0, a)

    # 2. 3重同心ギヤリング（逆回転しながら加速）
    outer_gear = build_gear_ring_obj("OuterGear", 1.55, 2.02, 0.24, 18, 0.18, mat_steel, segs=48)
    mid_gear = build_gear_ring_obj("MidGear", 0.96, 1.36, 0.20, 12, 0.14, mat_trim, segs=40)
    inner_slit = build_gear_ring_obj("InnerSlit", 0.78, 0.90, 0.08, 0, 0, mat_slit_emit, segs=40)
    outer_gear.location = (0, 0, -0.35)
    mid_gear.location = (0, 0, -0.18)
    inner_slit.location = (0, 0, -0.10)

    # 3. 6本メカニカルクランプアーム（内側へロックイン → クライマックスで開放）
    clamps = []
    for k in range(6):
        a = (2.0 * math.pi * k) / 6.0
        arm = build_box_obj(f"Clamp_{k}", 0.72, 0.18, 0.16, mat_steel)
        clamps.append((arm, a))

    # 4. 中央ダイヤモンド・フォージコア＋外殻2重オービットリング
    core = build_diamond_core("ForgeCore", 0.42, 0.82, mat_core_emit)
    orbit1 = build_gear_ring_obj("Orbit1", 0.62, 0.69, 0.05, 8, 0.05, mat_trim, segs=36)
    orbit2 = build_gear_ring_obj("Orbit2", 0.78, 0.84, 0.04, 0, 0, mat_slit_emit, segs=36)

    # 5. クライマックス衝撃波リング＆ホワイトアウト・フラッシュ球
    shock_ring = build_gear_ring_obj("ShockRing", 0.40, 0.56, 0.06, 0, 0, mat_core_emit, segs=48)
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=3, radius=0.1, location=(0, 0, 0.5))
    flash_sphere = bpy.context.active_object
    flash_sphere.name = "FlashSphere"
    flash_sphere.data.materials.append(mat_flash_emit)

    # ライト配置
    key_data = bpy.data.lights.new("KeyLight", type="AREA")
    key_data.energy = 280.0
    key_data.size = 3.2
    key_data.color = config["key_rgb"]
    key_obj = bpy.data.objects.new("KeyLight", key_data)
    bpy.context.collection.objects.link(key_obj)
    key_obj.location = (3.0, -2.8, 4.4)
    key_obj.rotation_euler = (Vector((0, 0, 0)) - key_obj.location).to_track_quat("-Z", "Y").to_euler()

    rim_data = bpy.data.lights.new("RimLight", type="AREA")
    rim_data.energy = 240.0
    rim_data.size = 2.6
    rim_data.color = config["rim_rgb"]
    rim_obj = bpy.data.objects.new("RimLight", rim_data)
    bpy.context.collection.objects.link(rim_obj)
    rim_obj.location = (-2.6, 2.8, 3.2)
    rim_obj.rotation_euler = (Vector((0, 0, 0)) - rim_obj.location).to_track_quat("-Z", "Y").to_euler()

    core_light_data = bpy.data.lights.new("CorePoint", type="POINT")
    core_light_data.energy = 80.0
    core_light_data.color = config["rim_rgb"]
    core_light = bpy.data.objects.new("CorePoint", core_light_data)
    bpy.context.collection.objects.link(core_light)
    core_light.location = (0, 0, 0.25)

    # カメラ設定
    cam_data = bpy.data.cameras.new("GachaCam")
    cam_data.lens = 34.0
    cam_obj = bpy.data.objects.new("GachaCam", cam_data)
    bpy.context.collection.objects.link(cam_obj)
    scene.camera = cam_obj

    # フレーム別キーフレーム生成（1..72）
    for f in range(1, 73):
        t = (f - 1) / 71.0
        # ギアの加速回転（終盤ほど超高速）
        spin_accel = t * t * 14.0 + t * 2.4
        outer_gear.rotation_euler = (0, 0, spin_accel * 1.1)
        outer_gear.keyframe_insert("rotation_euler", frame=f)

        mid_gear.rotation_euler = (0, 0, -spin_accel * 1.85)
        mid_gear.keyframe_insert("rotation_euler", frame=f)

        inner_slit.rotation_euler = (0, 0, spin_accel * 2.5)
        inner_slit.keyframe_insert("rotation_euler", frame=f)

        # クランプアーム：1..24で内側ロック、50..64で一気に外へ開放
        if f <= 24:
            u = f / 24.0
            ease = 1.0 - (1.0 - u) ** 3
            clamp_r = 2.05 - 0.82 * ease
        elif f <= 48:
            clamp_r = 1.23
        else:
            u = min(1.0, (f - 48) / 14.0)
            clamp_r = 1.23 + 1.15 * (u * u)
        for arm, a in clamps:
            arm.location = (math.cos(a) * clamp_r, math.sin(a) * clamp_r, 0.08)
            arm.rotation_euler = (0, 0, a)
            arm.keyframe_insert("location", frame=f)

        # 中央コア：徐々に浮上＆高速スピン＆オービットリング傾き展開
        lift = 0.0 if f < 16 else min(1.0, (f - 16) / 36.0)
        core_z = -0.08 + 0.72 * (lift * lift * (3 - 2 * lift))
        core_scale = 0.85 + 0.35 * lift + (0.45 * max(0.0, (f - 54) / 18.0))
        core.location = (0, 0, core_z)
        core.rotation_euler = (0, 0, spin_accel * 3.2)
        core.scale = (core_scale, core_scale, core_scale)
        core.keyframe_insert("location", frame=f)
        core.keyframe_insert("rotation_euler", frame=f)
        core.keyframe_insert("scale", frame=f)

        orbit1.location = (0, 0, core_z)
        orbit1.rotation_euler = (0.55 + t * 1.4, -0.35 + t * 1.1, spin_accel * 2.4)
        o1s = 0.9 + 0.55 * lift
        orbit1.scale = (o1s, o1s, o1s)
        orbit1.keyframe_insert("location", frame=f)
        orbit1.keyframe_insert("rotation_euler", frame=f)
        orbit1.keyframe_insert("scale", frame=f)

        orbit2.location = (0, 0, core_z)
        orbit2.rotation_euler = (-0.65 - t * 1.6, 0.45 - t * 0.9, -spin_accel * 2.9)
        o2s = (0.95 + 0.75 * lift) if config["extra_ring"] else (0.75 + 0.45 * lift)
        orbit2.scale = (o2s, o2s, o2s)
        orbit2.keyframe_insert("location", frame=f)
        orbit2.keyframe_insert("rotation_euler", frame=f)
        orbit2.keyframe_insert("scale", frame=f)

        # エミッション強度ランプアップ（クライマックスで強く輝く）
        pulse = 1.0 + 0.25 * math.sin(f * 0.65)
        em_core.inputs["Strength"].default_value = (3.5 + 22.0 * (t ** 2.2)) * pulse
        em_core.inputs["Strength"].keyframe_insert("default_value", frame=f)
        em_slit.inputs["Strength"].default_value = 2.2 + 12.0 * (t ** 2.0)
        em_slit.inputs["Strength"].keyframe_insert("default_value", frame=f)

        core_light.location = (0, 0, core_z)
        core_light.keyframe_insert("location", frame=f)
        core_light_data.energy = 60.0 + 780.0 * (t ** 2.3)
        core_light_data.keyframe_insert("energy", frame=f)

        # 衝撃波リング（f=50..68 で一気に外へ拡大）
        if f < 50:
            shock_ring.scale = (0.01, 0.01, 0.01)
            shock_ring.location = (0, 0, core_z)
        else:
            su = min(1.0, (f - 50) / 18.0)
            sc = 0.6 + 6.8 * (su ** 0.7)
            shock_ring.scale = (sc, sc, 1.0)
            shock_ring.location = (0, 0, core_z)
        shock_ring.keyframe_insert("scale", frame=f)
        shock_ring.keyframe_insert("location", frame=f)

        # カメラワーク：柱の内側(r<5.4)を滑らかに旋回しながら中央コアへ急接近ズーム
        cam_ang = -0.85 + t * 1.45
        cam_r = 4.9 - 2.65 * (t ** 0.85)
        cam_z = 4.1 - 2.65 * (t ** 0.9)
        if f >= 54:
            zu = (f - 54) / 18.0
            cam_r = max(1.25, cam_r - 0.85 * (zu * zu))
            cam_z = max(0.85, cam_z - 0.35 * zu)
        cam_pos = Vector((math.cos(cam_ang) * cam_r, math.sin(cam_ang) * cam_r, cam_z))
        look_target = Vector((0, 0, core_z * 0.85))
        cam_obj.location = cam_pos
        cam_obj.rotation_euler = (look_target - cam_pos).to_track_quat("-Z", "Y").to_euler()
        cam_obj.keyframe_insert("location", frame=f)
        cam_obj.keyframe_insert("rotation_euler", frame=f)

        # 終盤（f=63..72）でフラッシュ球がカメラを包み込みリビールカードへシームレス遷移
        if f < 63:
            flash_sphere.scale = (0.001, 0.001, 0.001)
            em_flash.inputs["Strength"].default_value = 0.0
        else:
            fu = (f - 63) / 9.0
            fs = 0.8 + 26.0 * (fu ** 1.4)
            flash_sphere.location = (0, 0, core_z)
            flash_sphere.scale = (fs, fs, fs)
            em_flash.inputs["Strength"].default_value = 18.0 * fu
        flash_sphere.keyframe_insert("scale", frame=f)
        flash_sphere.keyframe_insert("location", frame=f)
        em_flash.inputs["Strength"].keyframe_insert("default_value", frame=f)

    os.makedirs(VIDEOS_DIR, exist_ok=True)
    out_path = os.path.join(VIDEOS_DIR, f"gacha_{tier_id}.mp4")
    scene.render.filepath = out_path
    bpy.ops.render.render(animation=True)
    size_kb = os.path.getsize(out_path) // 1024
    print(f"RENDERED gacha_{tier_id}.mp4: {size_kb}KB")


def run_all():
    tiers = {
        "std": {
            "metal_col": col(0.62, 0.67, 0.74),
            "trim_col": col(0.32, 0.50, 0.72),
            "emit_col": col(0.30, 0.68, 0.96),
            "slit_col": col(0.18, 0.50, 0.84),
            "flash_col": col(0.82, 0.92, 1.00),
            "key_rgb": (0.86, 0.93, 1.0),
            "rim_rgb": (0.38, 0.72, 1.0),
            "extra_ring": False,
        },
        "sr": {
            "metal_col": col(0.56, 0.58, 0.68),
            "trim_col": col(0.56, 0.36, 0.84),
            "emit_col": col(0.66, 0.42, 0.98),
            "slit_col": col(0.50, 0.28, 0.86),
            "flash_col": col(0.92, 0.86, 1.00),
            "key_rgb": (0.94, 0.88, 1.0),
            "rim_rgb": (0.72, 0.46, 1.0),
            "extra_ring": True,
        },
        "ssr": {
            "metal_col": col(0.80, 0.72, 0.50),
            "trim_col": col(0.88, 0.74, 0.40),
            "emit_col": col(0.98, 0.84, 0.44),
            "slit_col": col(0.92, 0.72, 0.28),
            "flash_col": col(1.00, 0.96, 0.86),
            "key_rgb": (1.0, 0.94, 0.80),
            "rim_rgb": (1.0, 0.82, 0.40),
            "extra_ring": True,
        },
    }
    for tid, cfg in tiers.items():
        render_tier_video(tid, cfg)
    print("=== ALL 3 GACHA SUMMON VIDEOS COMPLETE ===")


if __name__ == "__main__":
    run_all()
