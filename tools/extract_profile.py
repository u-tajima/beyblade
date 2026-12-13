"""
Blender 上の上段パーツ（TopPart）メッシュ群から
72分割（5度刻み）の極座標プロファイル（radius / slopeAngle）を抽出し、
src/data/parts_top.json と同期するためのユーティリティ。
"""

import json
import math
import os
import bpy
from mathutils import Vector


def extract_polar_profile_from_objects(
    objects,
    segments: int = 72,
    fallback_radius: float = 0.68,
) -> dict:
    """
    指定メッシュオブジェクト群のワールド空間頂点・面法線から、
    360度を segments 分割した外周半径と刃の傾斜角（+: アッパー / -: スマッシュ）を抽出する。
    """
    depsgraph = bpy.context.evaluated_depsgraph_get()
    sector_size = (2.0 * math.pi) / segments

    # 各セクターの最大半径と、外周近傍面の傾斜サンプルを集計
    max_r = [0.0] * segments
    slope_weighted_sum = [0.0] * segments
    slope_weight_total = [0.0] * segments

    # 1st pass: 外周最大半径を取得
    mesh_records = []
    for obj in objects:
        if obj.type != "MESH":
            continue
        eval_obj = obj.evaluated_get(depsgraph)
        mesh = eval_obj.to_mesh()
        world_mat = eval_obj.matrix_world
        normal_mat = world_mat.to_3x3().inverted_safe().transposed()

        verts_world = [world_mat @ v.co for v in mesh.vertices]

        def record_point(pt):
            r = math.hypot(pt.x, pt.y)
            if r < 1e-4:
                return
            angle = math.atan2(pt.y, pt.x)
            if angle < 0.0:
                angle += 2.0 * math.pi
            idx = int(angle / sector_size) % segments
            if r > max_r[idx]:
                max_r[idx] = r

        for co in verts_world:
            record_point(co)

        # セクター境界落ちを防ぐため各エッジを4分割サンプリングして外周輪郭を隙間なく捕捉
        for edge in mesh.edges:
            p0 = verts_world[edge.vertices[0]]
            p1 = verts_world[edge.vertices[1]]
            for k in (0.25, 0.5, 0.75):
                record_point(p0.lerp(p1, k))

        mesh_records.append((eval_obj, mesh, world_mat, normal_mat, verts_world))

    # 空セクターがあれば近傍補完
    valid_radii = [r for r in max_r if r > 0.05]
    mean_valid = sum(valid_radii) / len(valid_radii) if valid_radii else fallback_radius
    for i in range(segments):
        if max_r[i] <= 0.05:
            max_r[i] = mean_valid

    # 2nd pass: 外周側面（半径が各セクター最大の 82% 以上）の面法線から傾斜角を計測
    # 外周面の法線が上向き (nz > 0) ならスマッシュ寄り (-)、下向き (nz < 0) ならアッパー寄り (+)
    # Blender Z-up: 刃の外周が下から上へせり出す「アッパー面」は下外向き法線 (nz < 0) になる
    for eval_obj, mesh, world_mat, normal_mat, verts_world in mesh_records:
        for poly in mesh.polygons:
            center_world = world_mat @ poly.center
            r = math.hypot(center_world.x, center_world.y)
            if r < 0.2:
                continue
            angle = math.atan2(center_world.y, center_world.x)
            if angle < 0.0:
                angle += 2.0 * math.pi
            idx = int(angle / sector_size) % segments

            # 外周エッジ近傍の面のみ評価（上下面の純水平面を除外）
            if r < max_r[idx] * 0.82:
                continue
            n_world = (normal_mat @ poly.normal).normalized()
            radial_dir = Vector((center_world.x / r, center_world.y / r, 0.0))
            radial_dot = n_world.dot(radial_dir)
            if radial_dot < 0.25:
                continue

            # 側面傾斜角: 下向き法線 (n.z < 0) => アッパー (+), 上向き法線 (n.z > 0) => スマッシュ (-)
            slope_rad = math.atan2(-n_world.z, max(radial_dot, 1e-4))
            # 過度な端面角度を安全域にクランプ
            slope_rad = max(-0.65, min(0.65, slope_rad))
            weight = poly.area * radial_dot
            slope_weighted_sum[idx] += slope_rad * weight
            slope_weight_total[idx] += weight

        eval_obj.to_mesh_clear()

    # 角度配列を整形し、隣接セクターの微小ノイズを軽く平滑化
    raw_slopes = []
    for i in range(segments):
        if slope_weight_total[i] > 1e-6:
            raw_slopes.append(slope_weighted_sum[i] / slope_weight_total[i])
        else:
            raw_slopes.append(0.0)

    smooth_slopes = []
    for i in range(segments):
        prev_s = raw_slopes[(i - 1) % segments]
        cur_s = raw_slopes[i]
        next_s = raw_slopes[(i + 1) % segments]
        val = 0.2 * prev_s + 0.6 * cur_s + 0.2 * next_s
        smooth_slopes.append(round(val, 4))

    rounded_radii = [round(r, 4) for r in max_r]
    return {
        "radius": rounded_radii,
        "slopeAngle": smooth_slopes,
    }


def upsert_top_part_json(json_path: str, part_entry: dict) -> None:
    """parts_top.json に指定 ID の上段パーツ定義を追加または更新する。"""
    os.makedirs(os.path.dirname(json_path), exist_ok=True)
    if os.path.exists(json_path):
        with open(json_path, "r", encoding="utf-8") as f:
            data = json.load(f)
    else:
        data = []

    replaced = False
    for i, item in enumerate(data):
        if item.get("id") == part_entry["id"]:
            data[i] = part_entry
            replaced = True
            break
    if not replaced:
        data.append(part_entry)

    with open(json_path, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
        f.write("\n")
