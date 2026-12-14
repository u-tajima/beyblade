"""
AAA級 3D ベイブレード全16パーツ（上段6種・中段5種・下段5種）プロシージャル生成スクリプト。
Blender 5.x + Blender MCP 環境で実行し、GLB 書き出しと src/data/parts_top.json の
72分割極座標プロファイル自動同期まで一括実行する。

マテリアル方針（AGENTS.md 5.1 準拠）:
- 1パーツあたり原則2マテリアル（Mat_ForgeMetal / Mat_CoreAccent）のみを使用。
- 頂点カラー（Color Attribute "Col"）で多色塗装・金属色分け・クリアアクセントを表現し、
  ドローコール最小化とAAA級の視覚密度を両立する。
"""

import math
import os
import sys
import bpy
import bmesh
from mathutils import Euler, Matrix, Vector

PROJECT_ROOT = r"c:\Users\tajim\projects\beyblade"
MODELS_DIR = os.path.join(PROJECT_ROOT, "public", "models")
TOP_JSON_PATH = os.path.join(PROJECT_ROOT, "src", "data", "parts_top.json")
TOOLS_DIR = os.path.join(PROJECT_ROOT, "tools")
if TOOLS_DIR not in sys.path:
    sys.path.insert(0, TOOLS_DIR)

from extract_profile import extract_polar_profile_from_objects, upsert_top_part_json


# ==============================================================================
# カラーパレット（sRGB -> リニア変換ヘルパー付き）
# ==============================================================================

def srgb_to_linear(c: float) -> float:
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def rgba(r: float, g: float, b: float, a: float = 1.0):
    return (srgb_to_linear(r), srgb_to_linear(g), srgb_to_linear(b), a)


COL_CHROME = rgba(0.86, 0.90, 0.96)
COL_SILVER = rgba(0.72, 0.77, 0.84)
COL_GUNMETAL = rgba(0.20, 0.24, 0.31)
COL_OBSIDIAN = rgba(0.11, 0.14, 0.19)
COL_GOLD = rgba(0.96, 0.75, 0.24)
COL_BRONZE = rgba(0.78, 0.48, 0.22)
COL_CYAN = rgba(0.12, 0.76, 0.98)
COL_DEEP_BLUE = rgba(0.08, 0.36, 0.78)
COL_CRIMSON = rgba(0.90, 0.14, 0.24)
COL_DARK_RED = rgba(0.52, 0.08, 0.14)
COL_EMERALD = rgba(0.10, 0.86, 0.56)
COL_TEAL = rgba(0.06, 0.52, 0.46)
COL_FLARE_ORANGE = rgba(0.98, 0.42, 0.08)
COL_AMBER = rgba(0.98, 0.70, 0.14)
COL_VIOLET = rgba(0.58, 0.28, 0.96)
COL_WHITE_GLOW = rgba(0.92, 0.96, 1.00)
COL_RUBBER_DARK = rgba(0.16, 0.18, 0.22)


# ==============================================================================
# シーン初期化＆マテリアル生成（各パーツ2マテリアル統一）
# ==============================================================================

def clear_scene():
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)
    for mesh in list(bpy.data.meshes):
        bpy.data.meshes.remove(mesh, do_unlink=True)
    for mat in list(bpy.data.materials):
        bpy.data.materials.remove(mat, do_unlink=True)


def create_aaa_materials():
    """
    2マテリアル構成:
    - Mat_ForgeMetal: 高精度鍛造メタル（Metallic 0.88, Roughness 0.23, Clearcoat 0.3）
    - Mat_CoreAccent: クリアエナメル＆微発光コア（白飛び防止のため Emission 0.22）
    """
    # 1. Mat_ForgeMetal
    mat_metal = bpy.data.materials.new(name="Mat_ForgeMetal")
    mat_metal.use_nodes = True
    nt = mat_metal.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    vcol = nt.nodes.new("ShaderNodeVertexColor")
    vcol.layer_name = "Col"

    bsdf.inputs["Metallic"].default_value = 0.90
    bsdf.inputs["Roughness"].default_value = 0.22
    if "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = 0.35
        bsdf.inputs["Coat Roughness"].default_value = 0.12
    nt.links.new(vcol.outputs["Color"], bsdf.inputs["Base Color"])
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    # 2. Mat_CoreAccent（白霞みゼロの深みあるハイグロス・メタリックエナメル）
    mat_accent = bpy.data.materials.new(name="Mat_CoreAccent")
    mat_accent.use_nodes = True
    nt2 = mat_accent.node_tree
    nt2.nodes.clear()
    out2 = nt2.nodes.new("ShaderNodeOutputMaterial")
    bsdf2 = nt2.nodes.new("ShaderNodeBsdfPrincipled")
    vcol2 = nt2.nodes.new("ShaderNodeVertexColor")
    vcol2.layer_name = "Col"

    bsdf2.inputs["Metallic"].default_value = 0.38
    bsdf2.inputs["Roughness"].default_value = 0.14
    if "Coat Weight" in bsdf2.inputs:
        bsdf2.inputs["Coat Weight"].default_value = 0.90
        bsdf2.inputs["Coat Roughness"].default_value = 0.05
    if "Emission Strength" in bsdf2.inputs:
        bsdf2.inputs["Emission Strength"].default_value = 0.0
    nt2.links.new(vcol2.outputs["Color"], bsdf2.inputs["Base Color"])
    nt2.links.new(bsdf2.outputs["BSDF"], out2.inputs["Surface"])

    return mat_metal, mat_accent


# ==============================================================================
# BMesh プロシージャル造形ビルダー（頂点カラー自動付与）
# ==============================================================================

class PartBuilder:
    """
    Mat_ForgeMetal と Mat_CoreAccent の2つの BMesh にすべてのサブパーツを
    頂点カラー付きで蓄積し、最後にエッジスプリット付きで統合出力するビルダー。
    """

    def __init__(self, name: str):
        self.name = name
        self.bm_metal = bmesh.new()
        self.bm_accent = bmesh.new()
        self.col_metal = self.bm_metal.loops.layers.color.new("Col")
        self.col_accent = self.bm_accent.loops.layers.color.new("Col")

    def _get_target(self, mat_kind: str):
        if mat_kind == "accent":
            return self.bm_accent, self.col_accent
        return self.bm_metal, self.col_metal

    def _paint_faces(self, faces, col_layer, color):
        for f in faces:
            if not f.is_valid:
                continue
            for loop in f.loops:
                loop[col_layer] = color

    def add_lathe(self, profile_rz, segments: int, color, mat_kind="metal",
                  angle_offset=0.0, cap_bottom=True, cap_top=True):
        """
        (r, z) の断面プロファイルから回転体（旋盤加工メッシュ）を生成する。
        r <= 1e-4 の点は極点として1頂点にまとめる。
        """
        bm, cl = self._get_target(mat_kind)
        rings = []
        created_faces = []

        for r, z in profile_rz:
            if r <= 1e-4:
                v = bm.verts.new((0.0, 0.0, z))
                rings.append([v])
            else:
                ring = []
                for i in range(segments):
                    a = angle_offset + (2.0 * math.pi * i) / segments
                    ring.append(bm.verts.new((math.cos(a) * r, math.sin(a) * r, z)))
                rings.append(ring)

        for k in range(len(rings) - 1):
            r0 = rings[k]
            r1 = rings[k + 1]
            if len(r0) == 1 and len(r1) > 1:
                p = r0[0]
                for i in range(segments):
                    try:
                        created_faces.append(bm.faces.new((p, r1[(i + 1) % segments], r1[i])))
                    except ValueError:
                        pass
            elif len(r0) > 1 and len(r1) == 1:
                p = r1[0]
                for i in range(segments):
                    try:
                        created_faces.append(bm.faces.new((r0[i], r0[(i + 1) % segments], p)))
                    except ValueError:
                        pass
            elif len(r0) > 1 and len(r1) > 1:
                for i in range(segments):
                    ni = (i + 1) % segments
                    try:
                        created_faces.append(bm.faces.new((r0[i], r0[ni], r1[ni], r1[i])))
                    except ValueError:
                        pass

        if cap_bottom and len(rings[0]) > 1:
            try:
                created_faces.append(bm.faces.new(list(reversed(rings[0]))))
            except ValueError:
                pass
        if cap_top and len(rings[-1]) > 1:
            try:
                created_faces.append(bm.faces.new(rings[-1]))
            except ValueError:
                pass

        self._paint_faces(created_faces, cl, color)

    def add_beveled_ring(self, r_in, r_out, z0, z1, bevel, segments, color, mat_kind="metal", angle_offset=0.0):
        """上下に45度面取りベベルを持つリング（フランジ・ウェイト・ベゼル用）"""
        b = min(bevel, (r_out - r_in) * 0.38, (z1 - z0) * 0.38)
        prof = [
            (r_in + b, z0),
            (r_out - b, z0),
            (r_out, z0 + b),
            (r_out, z1 - b),
            (r_out - b, z1),
            (r_in + b, z1),
            (r_in, z1 - b),
            (r_in, z0 + b),
            (r_in + b, z0),
        ]
        self.add_lathe(prof, segments, color, mat_kind=mat_kind, angle_offset=angle_offset,
                       cap_bottom=False, cap_top=False)

    def add_box(self, size, loc=(0, 0, 0), rot=(0, 0, 0), color=COL_CHROME, mat_kind="metal", bevel=0.0):
        """任意位置・回転・オプション面取り付きボックス"""
        bm, cl = self._get_target(mat_kind)
        mat = (
            Matrix.Translation(Vector(loc))
            @ Euler(rot, "XYZ").to_matrix().to_4x4()
            @ Matrix.Diagonal((size[0], size[1], size[2], 1.0))
        )
        res = bmesh.ops.create_cube(bm, size=1.0, matrix=mat)
        verts = res["verts"]
        faces = list({f for v in verts for f in v.link_faces})
        if bevel > 0.0:
            edges = list({e for f in faces for e in f.edges})
            bev = bmesh.ops.bevel(bm, geom=edges, offset=bevel, segments=1, affect="EDGES", clamp_overlap=True)
            faces = [f for f in faces if f.is_valid] + [f for f in bev.get("faces", []) if f.is_valid]
        self._paint_faces(faces, cl, color)

    def add_cylinder(self, radius_bottom, radius_top, depth, segments, loc=(0, 0, 0), rot=(0, 0, 0),
                     color=COL_CHROME, mat_kind="metal"):
        bm, cl = self._get_target(mat_kind)
        mat = Matrix.Translation(Vector(loc)) @ Euler(rot, "XYZ").to_matrix().to_4x4()
        res = bmesh.ops.create_cone(
            bm,
            cap_ends=True,
            cap_tris=False,
            segments=segments,
            radius1=radius_bottom,
            radius2=radius_top,
            depth=depth,
            matrix=mat,
        )
        faces = list({f for v in res["verts"] for f in v.link_faces})
        self._paint_faces(faces, cl, color)

    def add_sphere(self, radius, u_seg, v_seg, loc=(0, 0, 0), scale=(1, 1, 1), color=COL_CHROME, mat_kind="metal"):
        bm, cl = self._get_target(mat_kind)
        mat = (
            Matrix.Translation(Vector(loc))
            @ Matrix.Diagonal((scale[0], scale[1], scale[2], 1.0))
        )
        res = bmesh.ops.create_uvsphere(bm, u_segments=u_seg, v_segments=v_seg, radius=radius, matrix=mat)
        faces = list({f for v in res["verts"] for f in v.link_faces})
        self._paint_faces(faces, cl, color)

    def add_lofted_blade(self, sections, color, mat_kind="metal", angle_offset=0.0):
        """
        立体的なツイスト＆面取り刃を生成する高精細ロフト関数。
        sections: 各角度ステップの辞書リスト:
          { "ang": rad, "r_in": float, "r_out": float, "z_bot": float, "z_top": float,
            "slope_z": float (外周エッジの上下傾斜: +ならアッパー、-ならスマッシュ),
            "chamfer": float }
        各断面は6角形（上下外周エッジに面取り付き）で滑らかに接続される。
        """
        bm, cl = self._get_target(mat_kind)
        cos_o = math.cos(angle_offset)
        sin_o = math.sin(angle_offset)

        def to_world(ang, r, z):
            a = ang + angle_offset
            return bm.verts.new((math.cos(a) * r, math.sin(a) * r, z))

        rings = []
        for sec in sections:
            ang = sec["ang"]
            ri = sec["r_in"]
            ro = sec["r_out"]
            zb = sec["z_bot"]
            zt = sec["z_top"]
            slope = sec.get("slope_z", 0.0)
            ch = min(sec.get("chamfer", 0.028), (ro - ri) * 0.3, (zt - zb) * 0.3)

            # 外周エッジの傾き（+slope で外周下側が引っ込み上側が張り出す => 下外向き法線 => アッパー(+)）
            # (-slope で外周上側が引っ込み下側が張り出す => 上外向き法線 => スマッシュ(-))
            ro_bot = max(ri + ch * 1.5, ro - slope)
            ro_top = max(ri + ch * 1.5, ro + slope)

            # 6点断面（反時計回り）
            pts = [
                (ri, zb),
                (ro_bot - ch, zb),
                (ro_bot, zb + ch),
                (ro_top, zt - ch),
                (ro_top - ch, zt),
                (ri, zt),
            ]
            ring = [to_world(ang, r, z) for (r, z) in pts]
            rings.append(ring)

        created_faces = []
        n_pts = 6
        for k in range(len(rings) - 1):
            r0 = rings[k]
            r1 = rings[k + 1]
            for j in range(n_pts):
                nj = (j + 1) % n_pts
                try:
                    created_faces.append(bm.faces.new((r0[j], r1[j], r1[nj], r0[nj])))
                except ValueError:
                    pass

        # 両端キャップ
        try:
            created_faces.append(bm.faces.new(list(reversed(rings[0]))))
        except ValueError:
            pass
        try:
            created_faces.append(bm.faces.new(rings[-1]))
        except ValueError:
            pass

        self._paint_faces(created_faces, cl, color)

    def add_gear_teeth(self, tooth_count, r_root, r_tip, z0, z1, tooth_arc_ratio=0.42,
                       color=COL_GOLD, mat_kind="metal", angle_offset=0.0):
        """精密なインボリュート台形エクストリームギヤ歯車を生成"""
        bm, cl = self._get_target(mat_kind)
        step = (2.0 * math.pi) / tooth_count
        half_base = step * tooth_arc_ratio * 0.56
        half_tip = step * tooth_arc_ratio * 0.28
        created_faces = []

        for i in range(tooth_count):
            a = angle_offset + i * step
            pts2d = [
                (math.cos(a - half_base) * r_root, math.sin(a - half_base) * r_root),
                (math.cos(a - half_tip) * r_tip, math.sin(a - half_tip) * r_tip),
                (math.cos(a + half_tip) * r_tip, math.sin(a + half_tip) * r_tip),
                (math.cos(a + half_base) * r_root, math.sin(a + half_base) * r_root),
            ]
            bot = [bm.verts.new((x, y, z0)) for (x, y) in pts2d]
            top = [bm.verts.new((x, y, z1)) for (x, y) in pts2d]
            for j in range(4):
                nj = (j + 1) % 4
                try:
                    created_faces.append(bm.faces.new((bot[j], bot[nj], top[nj], top[j])))
                except ValueError:
                    pass
            try:
                created_faces.append(bm.faces.new(top))
                created_faces.append(bm.faces.new(list(reversed(bot))))
            except ValueError:
                pass

        self._paint_faces(created_faces, cl, color)

    def add_rivet_ring(self, count, radius, z, pin_r=0.026, pin_h=0.036,
                       angle_offset=0.0, color=COL_GOLD, mat_kind="metal"):
        """外周を固定する精密トルクスビス／リベット群"""
        for i in range(count):
            a = angle_offset + (2.0 * math.pi * i) / count
            x = math.cos(a) * radius
            y = math.sin(a) * radius
            # 座金（暗い金属）
            self.add_cylinder(pin_r * 1.38, pin_r * 1.25, pin_h * 0.45, 8,
                              loc=(x, y, z), color=COL_OBSIDIAN, mat_kind="metal")
            # 六角ボルト頭
            self.add_cylinder(pin_r, pin_r * 0.85, pin_h, 6,
                              loc=(x, y, z + pin_h * 0.35), color=color, mat_kind=mat_kind)

    def add_launcher_hooks(self, radius=0.295, z=0.235, accent_col=COL_CYAN):
        """本物のベイブレード上面にある対称2箇所のランチャーフック穴＆金属フレーム"""
        for i in range(2):
            a = i * math.pi + math.pi * 0.5
            x = math.cos(a) * radius
            y = math.sin(a) * radius
            # 金属枠
            self.add_box((0.068, 0.145, 0.042), loc=(x, y, z), rot=(0, 0, a),
                         color=COL_GUNMETAL, mat_kind="metal", bevel=0.008)
            # 内部リセス暗部
            self.add_box((0.042, 0.105, 0.048), loc=(x, y, z + 0.004), rot=(0, 0, a),
                         color=COL_OBSIDIAN, mat_kind="metal")
            # 爪ガイドアクセント
            self.add_box((0.016, 0.088, 0.052), loc=(x + math.cos(a) * 0.022, y + math.sin(a) * 0.022, z + 0.006),
                         rot=(0, 0, a), color=accent_col, mat_kind="accent")

    def add_gear_chip_base(self, z_top, bezel_col, core_bg_col, emblem_col, ring_accent_col):
        """中央ギアチップ（ビットチップ）の共通多層台座＋ギザギザベゼル"""
        # 外周ベゼルリング
        self.add_beveled_ring(0.185, 0.235, z_top - 0.075, z_top + 0.012, 0.014, 32,
                              color=bezel_col, mat_kind="metal")
        # ベゼル外周の精密ノッチ12個
        self.add_gear_teeth(12, 0.228, 0.246, z_top - 0.05, z_top + 0.004,
                            tooth_arc_ratio=0.45, color=bezel_col, mat_kind="metal")
        # チップ内部の深いベースプレート
        self.add_cylinder(0.192, 0.192, 0.052, 32, loc=(0, 0, z_top - 0.028),
                          color=core_bg_col, mat_kind="metal")
        # 発光クリアインナートリムリング
        self.add_beveled_ring(0.160, 0.184, z_top - 0.004, z_top + 0.018, 0.007, 32,
                              color=ring_accent_col, mat_kind="accent")
        # 中央ピボットジェム
        self.add_sphere(0.048, 16, 10, loc=(0, 0, z_top + 0.012), scale=(1.0, 1.0, 0.42),
                        color=emblem_col, mat_kind="accent")

    def finalize_and_export(self, filepath: str, mat_metal, mat_accent):
        """
        BMesh を Blender オブジェクトへ変換・法線再計算・34度エッジスプリット適用後、
        GLB へエクスポートしてオブジェクトリストを返す（極座標抽出用）。
        """
        created_objs = []

        for suffix, bm, mat in (
            ("Metal", self.bm_metal, mat_metal),
            ("Accent", self.bm_accent, mat_accent),
        ):
            if len(bm.verts) == 0:
                bm.free()
                continue
            bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
            mesh = bpy.data.meshes.new(f"{self.name}_{suffix}_Mesh")
            bm.to_mesh(mesh)
            bm.free()

            # スムーズシェーディング
            mesh.polygons.foreach_set("use_smooth", [True] * len(mesh.polygons))
            mesh.update()

            obj = bpy.data.objects.new(f"{self.name}_{suffix}", mesh)
            bpy.context.collection.objects.link(obj)
            obj.data.materials.append(mat)

            # 34度ハードエッジ分割で曲面は滑らか・面取りはカミソリエッジに
            mod = obj.modifiers.new(name="EdgeSplit", type="EDGE_SPLIT")
            mod.use_edge_angle = True
            mod.split_angle = math.radians(34.0)
            bpy.context.view_layer.objects.active = obj
            bpy.ops.object.modifier_apply(modifier=mod.name)

            created_objs.append(obj)

        # GLB エクスポート
        os.makedirs(os.path.dirname(filepath), exist_ok=True)
        bpy.ops.object.select_all(action="DESELECT")
        for obj in created_objs:
            obj.select_set(True)
        bpy.ops.export_scene.gltf(
            filepath=filepath,
            export_format="GLB",
            use_selection=True,
            export_yup=True,
            export_apply=True,
            export_materials="EXPORT",
            export_vertex_color="MATERIAL",
            export_all_vertex_colors=False,
        )
        return created_objs


# ==============================================================================
# 上段パーツ（Top / ブレード）全6種
# ==============================================================================

def build_top_base_chassis(b: PartBuilder, z_mid=0.14, primary_col=COL_GUNMETAL, accent_col=COL_CYAN):
    """全上段パーツ共通の精密ベースシャーシ（下段/中段との隙間ゼロ嵌合）"""
    # 中段との噛み合いベースリング
    b.add_beveled_ring(0.18, 0.44, 0.0, 0.075, 0.015, 36, color=COL_OBSIDIAN, mat_kind="metal")
    # メイン構造ディスク
    b.add_beveled_ring(0.20, 0.50, 0.055, z_mid + 0.06, 0.018, 36, color=primary_col, mat_kind="metal")
    # 冷却ベンチレーション用カラーリング（中層差し色）
    b.add_beveled_ring(0.32, 0.48, z_mid + 0.03, z_mid + 0.088, 0.014, 36, color=accent_col, mat_kind="accent")


def build_top_drake(mat_metal, mat_accent):
    """1. DRAKE VORTEX: 3枚超鋭角ドラゴンアッパー刃（クローム×エレクトリックシアン×ゴールド）"""
    b = PartBuilder("top_drake")
    build_top_base_chassis(b, z_mid=0.145, primary_col=COL_GUNMETAL, accent_col=COL_DEEP_BLUE)

    # 3枚の立体ツイスト・ドラゴンアッパーメタル刃
    for k in range(3):
        base_a = (2.0 * math.pi * k) / 3.0
        secs = []
        steps = 14
        for s in range(steps + 1):
            t = s / steps
            ang = t * math.radians(102.0)
            # 先端にかけて大きく張り出すドラゴンウイング輪郭（最大半径 0.77）
            if t < 0.65:
                u = t / 0.65
                r_out = 0.50 + 0.27 * (u ** 0.85)
                slope = 0.045 + 0.055 * u  # 強いアッパー傾斜
            else:
                u = (t - 0.65) / 0.35
                r_out = 0.77 - 0.25 * (u ** 1.35)
                slope = 0.08 * (1.0 - u)
            z_bot = 0.03 + 0.04 * (1.0 - t)
            z_top = 0.22 + 0.075 * math.sin(t * math.pi * 0.88)
            secs.append({
                "ang": ang, "r_in": 0.43, "r_out": r_out,
                "z_bot": z_bot, "z_top": z_top, "slope_z": slope, "chamfer": 0.026,
            })
        b.add_lofted_blade(secs, color=COL_CHROME, mat_kind="metal", angle_offset=base_a)

        # 上面インナー・エレクトリックシアン翼アーマー（立体段差付き）
        armor_secs = []
        for s in range(9):
            t = s / 8.0
            ang = math.radians(10.0) + t * math.radians(78.0)
            r_out = 0.44 + 0.21 * math.sin(t * math.pi * 0.85)
            armor_secs.append({
                "ang": ang, "r_in": 0.25, "r_out": r_out,
                "z_bot": 0.19, "z_top": 0.275 + 0.025 * math.sin(t * math.pi),
                "slope_z": 0.02, "chamfer": 0.016,
            })
        b.add_lofted_blade(armor_secs, color=COL_CYAN, mat_kind="accent", angle_offset=base_a)

        # 先端の鍛造ゴールドナックルスパイク
        tip_a = base_a + math.radians(66.0)
        b.add_box((0.11, 0.055, 0.11),
                  loc=(math.cos(tip_a) * 0.66, math.sin(tip_a) * 0.66, 0.18),
                  rot=(0.15, -0.18, tip_a + 0.35), color=COL_GOLD, mat_kind="metal", bevel=0.012)

        # 放射状スピードリブ（ダークガンメタル）
        rib_a = base_a + math.radians(42.0)
        b.add_box((0.24, 0.036, 0.045),
                  loc=(math.cos(rib_a) * 0.42, math.sin(rib_a) * 0.42, 0.275),
                  rot=(0, -0.08, rib_a + 0.25), color=COL_SILVER, mat_kind="metal", bevel=0.008)

    b.add_rivet_ring(3, 0.36, 0.265, pin_r=0.028, pin_h=0.035, angle_offset=math.radians(24.0), color=COL_GOLD)
    b.add_launcher_hooks(radius=0.295, z=0.255, accent_col=COL_CYAN)
    b.add_gear_chip_base(0.285, bezel_col=COL_SILVER, core_bg_col=COL_OBSIDIAN,
                         emblem_col=COL_CYAN, ring_accent_col=COL_CYAN)

    # 3翼ドラゴンファング3Dレリーフ
    for k in range(3):
        a = (2.0 * math.pi * k) / 3.0 + math.radians(20.0)
        b.add_box((0.125, 0.028, 0.022),
                  loc=(math.cos(a) * 0.095, math.sin(a) * 0.095, 0.295),
                  rot=(0, 0, a + 0.42), color=COL_WHITE_GLOW, mat_kind="accent", bevel=0.004)

    return b.finalize_and_export(os.path.join(MODELS_DIR, "top_drake.glb"), mat_metal, mat_accent)


def build_top_titan(mat_metal, mat_accent):
    """2. TITAN OVERLORD: 5枚重装甲スマッシュ刃（ガンメタル×クリムゾン×シャンパンゴールド）"""
    b = PartBuilder("top_titan")
    build_top_base_chassis(b, z_mid=0.155, primary_col=COL_OBSIDIAN, accent_col=COL_DARK_RED)

    # 段付きヘビーメタル・インナーウェイトリング
    b.add_beveled_ring(0.42, 0.56, 0.05, 0.245, 0.024, 40, color=COL_GUNMETAL, mat_kind="metal")

    # 5枚の重厚スマッシュ刃（上から叩き落とす負傾斜）
    for k in range(5):
        base_a = (2.0 * math.pi * k) / 5.0
        secs = []
        steps = 10
        for s in range(steps + 1):
            t = s / steps
            ang = t * math.radians(64.0)
            peak = math.sin(t * math.pi)
            r_out = 0.56 + 0.165 * (peak ** 0.72)
            # 負の slope_z で外周上側が引っ込み下側が張り出すスマッシュ面を形成
            slope = -0.055 * (0.4 + 0.6 * peak)
            z_bot = 0.03
            z_top = 0.245 + 0.045 * peak
            secs.append({
                "ang": ang, "r_in": 0.44, "r_out": r_out,
                "z_bot": z_bot, "z_top": z_top, "slope_z": slope, "chamfer": 0.026,
            })
        b.add_lofted_blade(secs, color=COL_SILVER, mat_kind="metal", angle_offset=base_a)

        # 上面クリムゾン装甲プレート
        arm_secs = []
        for s in range(7):
            t = s / 6.0
            ang = math.radians(8.0) + t * math.radians(48.0)
            r_out = 0.46 + 0.16 * math.sin(t * math.pi)
            arm_secs.append({
                "ang": ang, "r_in": 0.25, "r_out": r_out,
                "z_bot": 0.21, "z_top": 0.295, "slope_z": -0.018, "chamfer": 0.015,
            })
        b.add_lofted_blade(arm_secs, color=COL_CRIMSON, mat_kind="accent", angle_offset=base_a)

        # 鍛造ゴールドの放射アームリブ
        ra = base_a + math.radians(32.0)
        b.add_box((0.26, 0.052, 0.044),
                  loc=(math.cos(ra) * 0.44, math.sin(ra) * 0.44, 0.285),
                  rot=(0, 0.06, ra), color=COL_GOLD, mat_kind="metal", bevel=0.01)

    b.add_rivet_ring(5, 0.37, 0.285, pin_r=0.025, pin_h=0.036, angle_offset=math.radians(32.0), color=COL_GOLD)
    b.add_launcher_hooks(radius=0.295, z=0.268, accent_col=COL_CRIMSON)
    b.add_gear_chip_base(0.30, bezel_col=COL_GOLD, core_bg_col=COL_OBSIDIAN,
                         emblem_col=COL_CRIMSON, ring_accent_col=COL_CRIMSON)

    # 5峰王冠シールド3Dレリーフ
    for k in range(5):
        a = (2.0 * math.pi * k) / 5.0
        b.add_box((0.095, 0.032, 0.022),
                  loc=(math.cos(a) * 0.095, math.sin(a) * 0.095, 0.31),
                  rot=(0, 0, a), color=COL_GOLD, mat_kind="metal", bevel=0.004)

    return b.finalize_and_export(os.path.join(MODELS_DIR, "top_titan.glb"), mat_metal, mat_accent)


def build_top_aegis(mat_metal, mat_accent):
    """3. AEGIS FORTRESS: 12枚円環多層ディフレクター＋4ショックバンパー（チタン銀×エメラルド×ゴールド）"""
    b = PartBuilder("top_aegis")
    build_top_base_chassis(b, z_mid=0.16, primary_col=COL_GUNMETAL, accent_col=COL_TEAL)

    # 高慣性アウターフライホイール主リング（真円ベース・半径 0.69）
    b.add_beveled_ring(0.50, 0.69, 0.035, 0.255, 0.038, 48, color=COL_CHROME, mat_kind="metal")
    # 内側ステップド・アーマードーム
    b.add_beveled_ring(0.24, 0.54, 0.16, 0.28, 0.026, 48, color=COL_GUNMETAL, mat_kind="metal")

    # 12枚の重なり合う装甲ディフレクターフィン
    for k in range(12):
        a = (2.0 * math.pi * k) / 12.0
        is_major = (k % 3 == 0)
        r_mid = 0.61 if is_major else 0.595
        b.add_box((0.15, 0.085 if is_major else 0.068, 0.115),
                  loc=(math.cos(a) * r_mid, math.sin(a) * r_mid, 0.185),
                  rot=(0.08, -0.06, a + 0.22),
                  color=COL_SILVER if is_major else COL_GUNMETAL, mat_kind="metal", bevel=0.014)

    # 4箇所の大型エメラルド・ショックアブソーバーバンパー＆ゴールドガード
    for k in range(4):
        base_a = (2.0 * math.pi * k) / 4.0 + math.radians(15.0)
        b_secs = []
        for s in range(7):
            t = s / 6.0
            ang = t * math.radians(52.0)
            peak = math.sin(t * math.pi)
            b_secs.append({
                "ang": ang, "r_in": 0.48, "r_out": 0.67 + 0.048 * peak,
                "z_bot": 0.13, "z_top": 0.27 + 0.02 * peak, "slope_z": 0.01, "chamfer": 0.018,
            })
        b.add_lofted_blade(b_secs, color=COL_EMERALD, mat_kind="accent", angle_offset=base_a)

        ga = base_a + math.radians(26.0)
        b.add_box((0.20, 0.044, 0.045),
                  loc=(math.cos(ga) * 0.39, math.sin(ga) * 0.39, 0.285),
                  rot=(0, 0, ga), color=COL_GOLD, mat_kind="metal", bevel=0.008)

    b.add_rivet_ring(8, 0.43, 0.275, pin_r=0.022, pin_h=0.032, angle_offset=math.radians(22.5), color=COL_GOLD)
    b.add_launcher_hooks(radius=0.295, z=0.268, accent_col=COL_EMERALD)
    b.add_gear_chip_base(0.30, bezel_col=COL_CHROME, core_bg_col=COL_OBSIDIAN,
                         emblem_col=COL_EMERALD, ring_accent_col=COL_EMERALD)

    # 8角フォートレス宝石コア3Dレリーフ
    b.add_beveled_ring(0.065, 0.125, 0.292, 0.322, 0.01, 8, color=COL_GOLD, mat_kind="metal")

    return b.finalize_and_export(os.path.join(MODELS_DIR, "top_aegis.glb"), mat_metal, mat_accent)


def build_top_valkyrie(mat_metal, mat_accent):
    """4. VALKYRIE PHANTOM【新規】: 4枚二段連撃スラッシュウイング（クローム×ブラッドクリムゾン×ロイヤルゴールド）"""
    b = PartBuilder("top_valkyrie")
    build_top_base_chassis(b, z_mid=0.145, primary_col=COL_DEEP_BLUE, accent_col=COL_CRIMSON)

    # 4枚の二段スラッシュブレード（前刃が鋭角アッパー、後刃が大型メタル打撃ブロック）
    for k in range(4):
        base_a = (2.0 * math.pi * k) / 4.0
        # 前刃：超鋭角スラッシュウイング（半径 0.76 まで伸びる）
        secs = []
        steps = 12
        for s in range(steps + 1):
            t = s / steps
            ang = t * math.radians(76.0)
            if t < 0.52:
                u = t / 0.52
                r_out = 0.50 + 0.26 * (u ** 0.78)
                slope = 0.035 + 0.045 * u
            elif t < 0.72:
                u = (t - 0.52) / 0.20
                r_out = 0.76 - 0.14 * u
                slope = 0.02
            else:
                u = (t - 0.72) / 0.28
                # 後段のメタル打撃ブロック（連撃の2段目）
                r_out = 0.62 + 0.08 * math.sin(u * math.pi)
                slope = -0.025
            z_bot = 0.035 + 0.03 * (1.0 - t)
            z_top = 0.23 + 0.065 * math.sin(t * math.pi * 0.9)
            secs.append({
                "ang": ang, "r_in": 0.42, "r_out": r_out,
                "z_bot": z_bot, "z_top": z_top, "slope_z": slope, "chamfer": 0.024,
            })
        b.add_lofted_blade(secs, color=COL_CHROME, mat_kind="metal", angle_offset=base_a)

        # 上層ブラッドクリムゾン翼アーマー
        wing_secs = []
        for s in range(8):
            t = s / 7.0
            ang = math.radians(6.0) + t * math.radians(58.0)
            r_out = 0.44 + 0.23 * (math.sin(t * math.pi * 0.82) ** 0.8)
            wing_secs.append({
                "ang": ang, "r_in": 0.24, "r_out": r_out,
                "z_bot": 0.20, "z_top": 0.29 + 0.02 * math.sin(t * math.pi),
                "slope_z": 0.025, "chamfer": 0.016,
            })
        b.add_lofted_blade(wing_secs, color=COL_CRIMSON, mat_kind="accent", angle_offset=base_a)

        # ロイヤルゴールドのスラッシュブレード装飾エッジ
        ga = base_a + math.radians(38.0)
        b.add_box((0.25, 0.042, 0.05),
                  loc=(math.cos(ga) * 0.50, math.sin(ga) * 0.50, 0.285),
                  rot=(0.12, -0.1, ga + 0.35), color=COL_GOLD, mat_kind="metal", bevel=0.008)

    b.add_rivet_ring(4, 0.365, 0.275, pin_r=0.026, pin_h=0.036, angle_offset=math.radians(45.0), color=COL_GOLD)
    b.add_launcher_hooks(radius=0.295, z=0.262, accent_col=COL_GOLD)
    b.add_gear_chip_base(0.295, bezel_col=COL_GOLD, core_bg_col=COL_DEEP_BLUE,
                         emblem_col=COL_CRIMSON, ring_accent_col=COL_GOLD)

    # 双翼V字ヴァルキリー3Dレリーフ
    for side in (-1, 1):
        b.add_box((0.14, 0.03, 0.024), loc=(side * 0.055, 0.02, 0.305),
                  rot=(0, 0, side * 0.55), color=COL_WHITE_GLOW, mat_kind="accent", bevel=0.004)
        b.add_box((0.10, 0.024, 0.020), loc=(side * 0.075, -0.04, 0.303),
                  rot=(0, 0, side * 0.95), color=COL_GOLD, mat_kind="metal", bevel=0.004)

    return b.finalize_and_export(os.path.join(MODELS_DIR, "top_valkyrie.glb"), mat_metal, mat_accent)


def build_top_phoenix(mat_metal, mat_accent):
    """5. PHOENIX FLARE【新規】: 6枚流線フェザー刃＋高慣性フライホイール（ダークチタン×フレアオレンジ×サンバーストゴールド）"""
    b = PartBuilder("top_phoenix")
    build_top_base_chassis(b, z_mid=0.155, primary_col=COL_OBSIDIAN, accent_col=COL_FLARE_ORANGE)

    # 外周高慣性フライホイールリング（遠心スタミナ特化）
    b.add_beveled_ring(0.52, 0.67, 0.03, 0.21, 0.03, 48, color=COL_GOLD, mat_kind="metal")

    # 6枚の流線スウェプト・フェザーブレード
    for k in range(6):
        base_a = (2.0 * math.pi * k) / 6.0
        secs = []
        steps = 9
        for s in range(steps + 1):
            t = s / steps
            ang = t * math.radians(52.0)
            wave = math.sin(t * math.pi)
            r_out = 0.62 + 0.115 * (wave ** 0.75)
            slope = 0.022 * math.cos(t * math.pi)  # 前半わずかにアッパー、後半わずかにスマッシュの流線刃
            secs.append({
                "ang": ang, "r_in": 0.44, "r_out": r_out,
                "z_bot": 0.08, "z_top": 0.255 + 0.035 * wave,
                "slope_z": slope, "chamfer": 0.022,
            })
        b.add_lofted_blade(secs, color=COL_GUNMETAL, mat_kind="metal", angle_offset=base_a)

        # 燃えるフレアオレンジ・フェザーインレイ
        fa = base_a + math.radians(22.0)
        b.add_box((0.26, 0.056, 0.052),
                  loc=(math.cos(fa) * 0.47, math.sin(fa) * 0.47, 0.272),
                  rot=(0.08, -0.06, fa + 0.42), color=COL_FLARE_ORANGE, mat_kind="accent", bevel=0.01)

        # ゴールドの翼脈ブレード
        ga = base_a + math.radians(34.0)
        b.add_box((0.20, 0.026, 0.038),
                  loc=(math.cos(ga) * 0.52, math.sin(ga) * 0.52, 0.285),
                  rot=(0, 0, ga + 0.32), color=COL_AMBER, mat_kind="accent", bevel=0.006)

    b.add_rivet_ring(6, 0.37, 0.28, pin_r=0.022, pin_h=0.034, angle_offset=math.radians(15.0), color=COL_GOLD)
    b.add_launcher_hooks(radius=0.295, z=0.265, accent_col=COL_AMBER)
    b.add_gear_chip_base(0.298, bezel_col=COL_GOLD, core_bg_col=COL_OBSIDIAN,
                         emblem_col=COL_FLARE_ORANGE, ring_accent_col=COL_AMBER)

    # 6弁太陽フェニックス3Dレリーフ
    for k in range(6):
        a = (2.0 * math.pi * k) / 6.0
        b.add_box((0.11, 0.024, 0.022),
                  loc=(math.cos(a) * 0.088, math.sin(a) * 0.088, 0.308),
                  rot=(0, 0, a + 0.35), color=COL_FLARE_ORANGE, mat_kind="accent", bevel=0.004)

    return b.finalize_and_export(os.path.join(MODELS_DIR, "top_phoenix.glb"), mat_metal, mat_accent)


def build_top_cerberus(mat_metal, mat_accent):
    """6. CERBERUS FANG【新規】: 2枚超極厚ダブルハンマー重打撃刃＋4サブ牙（漆黒×ネオンエメラルド×クローム）"""
    b = PartBuilder("top_cerberus")
    build_top_base_chassis(b, z_mid=0.16, primary_col=COL_OBSIDIAN, accent_col=COL_EMERALD)

    # 2枚の超極厚ダブルハンマー・ヘビーアッパー刃（半径 0.785 の超重量一撃特化！）
    for k in range(2):
        base_a = k * math.pi
        secs = []
        steps = 16
        for s in range(steps + 1):
            t = s / steps
            ang = t * math.radians(122.0)
            if t < 0.58:
                u = t / 0.58
                r_out = 0.54 + 0.245 * (u ** 0.75)
                slope = 0.04 + 0.055 * u
            else:
                u = (t - 0.58) / 0.42
                r_out = 0.785 - 0.24 * (u ** 1.15)
                slope = 0.05 * (1.0 - u)
            z_bot = 0.025
            z_top = 0.255 + 0.065 * math.sin(t * math.pi)
            secs.append({
                "ang": ang, "r_in": 0.42, "r_out": r_out,
                "z_bot": z_bot, "z_top": z_top, "slope_z": slope, "chamfer": 0.028,
            })
        b.add_lofted_blade(secs, color=COL_GUNMETAL, mat_kind="metal", angle_offset=base_a)

        # ハンマー先端の鍛造クローム極厚ナックルブロック
        na = base_a + math.radians(66.0)
        b.add_box((0.18, 0.15, 0.19),
                  loc=(math.cos(na) * 0.65, math.sin(na) * 0.65, 0.175),
                  rot=(0.12, -0.15, na + 0.2), color=COL_CHROME, mat_kind="metal", bevel=0.022)

        # ネオンエメラルド発光牙インレイ（2本/側）
        for sub_deg in (32.0, 88.0):
            fa = base_a + math.radians(sub_deg)
            b.add_box((0.26, 0.048, 0.055),
                      loc=(math.cos(fa) * 0.48, math.sin(fa) * 0.48, 0.285),
                      rot=(0.06, -0.06, fa + 0.25), color=COL_EMERALD, mat_kind="accent", bevel=0.01)

        # 反対側のサブカウンター牙（流線型ロフトブレードで一体造形）
        sub_secs = []
        for s in range(7):
            t = s / 6.0
            ang = math.radians(124.0) + t * math.radians(46.0)
            peak = math.sin(t * math.pi)
            sub_secs.append({
                "ang": ang, "r_in": 0.44, "r_out": 0.54 + 0.11 * (peak ** 0.75),
                "z_bot": 0.055, "z_top": 0.21 + 0.03 * peak, "slope_z": -0.025, "chamfer": 0.018,
            })
        b.add_lofted_blade(sub_secs, color=COL_SILVER, mat_kind="metal", angle_offset=base_a)

    b.add_rivet_ring(6, 0.37, 0.288, pin_r=0.026, pin_h=0.036, angle_offset=math.radians(30.0), color=COL_CHROME)
    b.add_launcher_hooks(radius=0.295, z=0.272, accent_col=COL_EMERALD)
    b.add_gear_chip_base(0.308, bezel_col=COL_GUNMETAL, core_bg_col=COL_OBSIDIAN,
                         emblem_col=COL_EMERALD, ring_accent_col=COL_EMERALD)

    # 双牙トライデント3Dレリーフ
    for k in range(2):
        a = k * math.pi + math.radians(45.0)
        b.add_box((0.14, 0.036, 0.026),
                  loc=(math.cos(a) * 0.08, math.sin(a) * 0.08, 0.318),
                  rot=(0, 0, a), color=COL_EMERALD, mat_kind="accent", bevel=0.005)
    b.add_box((0.20, 0.022, 0.024), loc=(0, 0, 0.320), rot=(0, 0, math.radians(-45.0)),
              color=COL_CHROME, mat_kind="metal", bevel=0.004)

    return b.finalize_and_export(os.path.join(MODELS_DIR, "top_cerberus.glb"), mat_metal, mat_accent)


# ==============================================================================
# 中段パーツ（Mid / ラチェット＆ギミックコア）全5種
# ==============================================================================

def build_mid_core_hub(b: PartBuilder, h: float, hub_col=COL_GUNMETAL, lock_col=COL_GOLD):
    """全中段共通の中央ロックシリンダー＆精密ラチェット歯"""
    b.add_beveled_ring(0.11, 0.25, 0.0, h, 0.014, 32, color=hub_col, mat_kind="metal")
    b.add_beveled_ring(0.22, 0.34, h * 0.16, h * 0.84, 0.016, 32, color=COL_OBSIDIAN, mat_kind="metal")
    # 上下のロック噛み合い爪
    b.add_gear_teeth(8, 0.18, 0.23, h - 0.022, h + 0.012, tooth_arc_ratio=0.45, color=lock_col, mat_kind="metal")
    b.add_gear_teeth(8, 0.16, 0.20, -0.010, 0.018, tooth_arc_ratio=0.45, color=lock_col, mat_kind="metal")


def build_mid_low_spring(mat_metal, mat_accent):
    """1. LOW RECOIL-60 (h=0.14): 3方向リコイルピストン＋実コイルバネ造形"""
    h = 0.14
    b = PartBuilder("mid_low_spring")
    build_mid_core_hub(b, h, hub_col=COL_GUNMETAL, lock_col=COL_GOLD)
    b.add_beveled_ring(0.32, 0.48, 0.015, h - 0.015, 0.018, 36, color=COL_SILVER, mat_kind="metal")

    for k in range(3):
        a = (2.0 * math.pi * k) / 3.0
        # 放射ダンパーピストン＋実コイルバネ（4段リング）
        for ring_i in range(4):
            rr = 0.33 + ring_i * 0.036
            b.add_cylinder(0.036, 0.036, 0.016, 12,
                           loc=(math.cos(a) * rr, math.sin(a) * rr, h * 0.5),
                           rot=(0, math.pi * 0.5, a), color=COL_GOLD, mat_kind="metal")
        # 外周リコイルバンパーブロック
        b.add_box((0.095, 0.17, h * 0.82),
                  loc=(math.cos(a) * 0.49, math.sin(a) * 0.49, h * 0.5),
                  rot=(0, 0, a), color=COL_CYAN, mat_kind="accent", bevel=0.014)
        # 補助メタルスタビライザー
        sa = a + math.pi / 3.0
        b.add_box((0.08, 0.11, h * 0.65),
                  loc=(math.cos(sa) * 0.46, math.sin(sa) * 0.46, h * 0.5),
                  rot=(0, 0, sa), color=COL_GUNMETAL, mat_kind="metal", bevel=0.01)

    return b.finalize_and_export(os.path.join(MODELS_DIR, "mid_low_spring.glb"), mat_metal, mat_accent)


def build_mid_std_ring(mat_metal, mat_accent):
    """2. AERO FREE-70 (h=0.20): 2重ベアリングレース＋6枚フリー回転スライドバンパー"""
    h = 0.20
    b = PartBuilder("mid_std_ring")
    build_mid_core_hub(b, h, hub_col=COL_SILVER, lock_col=COL_GOLD)
    # 2重フリーベアリングレース
    b.add_beveled_ring(0.32, 0.45, 0.025, h - 0.025, 0.02, 40, color=COL_GUNMETAL, mat_kind="metal")
    b.add_beveled_ring(0.45, 0.54, 0.04, h - 0.04, 0.022, 40, color=COL_CHROME, mat_kind="metal")
    # 露出マイクロベアリング球（12粒）
    for k in range(12):
        a = (2.0 * math.pi * k) / 12.0
        b.add_sphere(0.024, 10, 8, loc=(math.cos(a) * 0.45, math.sin(a) * 0.45, h * 0.84),
                     color=COL_GOLD, mat_kind="metal")
    # 6枚スライドバンパー
    for k in range(6):
        a = (2.0 * math.pi * k) / 6.0
        b.add_box((0.075, 0.15, h * 0.62),
                  loc=(math.cos(a) * 0.535, math.sin(a) * 0.535, h * 0.5),
                  rot=(0, 0, a + 0.18), color=COL_EMERALD, mat_kind="accent", bevel=0.014)

    return b.finalize_and_export(os.path.join(MODELS_DIR, "mid_std_ring.glb"), mat_metal, mat_accent)


def build_mid_high_wing(mat_metal, mat_accent):
    """3. HIGH WING-80 (h=0.27): 4枚多関節エアロ展開ウイング＋油圧ヒンジ＋発光ライン"""
    h = 0.27
    b = PartBuilder("mid_high_wing")
    build_mid_core_hub(b, h, hub_col=COL_GUNMETAL, lock_col=COL_GOLD)
    # 上下2段の空力シュラウドリング
    b.add_beveled_ring(0.28, 0.44, 0.02, 0.10, 0.018, 36, color=COL_SILVER, mat_kind="metal")
    b.add_beveled_ring(0.28, 0.47, 0.16, h - 0.02, 0.018, 36, color=COL_GUNMETAL, mat_kind="metal")

    for k in range(4):
        a = (2.0 * math.pi * k) / 4.0
        # 縦柱ストラット＆油圧ヒンジ
        b.add_cylinder(0.032, 0.032, h * 0.78, 10,
                       loc=(math.cos(a) * 0.40, math.sin(a) * 0.40, h * 0.5),
                       color=COL_GOLD, mat_kind="metal")
        # 4枚の展開エアロブレード（外周に斜め張り出し）
        wa = a + math.radians(18.0)
        b.add_box((0.24, 0.075, 0.095),
                  loc=(math.cos(wa) * 0.49, math.sin(wa) * 0.49, h * 0.56),
                  rot=(0.18, -0.14, wa + 0.42), color=COL_CHROME, mat_kind="metal", bevel=0.014)
        # ウイング発光エネルギーライン
        b.add_box((0.21, 0.034, 0.035),
                  loc=(math.cos(wa) * 0.51, math.sin(wa) * 0.51, h * 0.72),
                  rot=(0.18, -0.14, wa + 0.42), color=COL_FLARE_ORANGE, mat_kind="accent", bevel=0.008)

    return b.finalize_and_export(os.path.join(MODELS_DIR, "mid_high_wing.glb"), mat_metal, mat_accent)


def build_mid_ultra_low(mat_metal, mat_accent):
    """4. ZERO SPIKE-55【新規】(h=0.12): 超低重心5枚鋭角アンダーブレード＋鍛造ハブ"""
    h = 0.12
    b = PartBuilder("mid_ultra_low")
    build_mid_core_hub(b, h, hub_col=COL_OBSIDIAN, lock_col=COL_CRIMSON)
    b.add_beveled_ring(0.28, 0.46, 0.012, h - 0.012, 0.016, 36, color=COL_GUNMETAL, mat_kind="metal")

    for k in range(5):
        a = (2.0 * math.pi * k) / 5.0
        # 鋭角アンダーアタック刃（5枚・流線スウェプト形状）
        u_secs = []
        for s in range(7):
            t = s / 6.0
            ang = t * math.radians(48.0)
            peak = math.sin(t * math.pi)
            u_secs.append({
                "ang": ang, "r_in": 0.36, "r_out": 0.45 + 0.105 * (peak ** 0.7),
                "z_bot": 0.018, "z_top": h - 0.018, "slope_z": 0.018, "chamfer": 0.014,
            })
        b.add_lofted_blade(u_secs, color=COL_CHROME, mat_kind="metal", angle_offset=a)
        ra = a + math.radians(24.0)
        b.add_box((0.13, 0.034, 0.024),
                  loc=(math.cos(ra) * 0.43, math.sin(ra) * 0.43, h - 0.014),
                  rot=(0, 0, ra + 0.35), color=COL_CRIMSON, mat_kind="accent", bevel=0.005)

    return b.finalize_and_export(os.path.join(MODELS_DIR, "mid_ultra_low.glb"), mat_metal, mat_accent)


def build_mid_heavy_guard(mat_metal, mat_accent):
    """5. FORTRESS-75【新規】(h=0.19): 超バースト耐性・8角重装甲＋2重ロックガード"""
    h = 0.19
    b = PartBuilder("mid_heavy_guard")
    build_mid_core_hub(b, h, hub_col=COL_SILVER, lock_col=COL_GOLD)
    # 8角鍛造ヘビーウェイト装甲
    b.add_beveled_ring(0.30, 0.55, 0.018, h - 0.018, 0.028, 8, color=COL_GUNMETAL, mat_kind="metal")
    b.add_beveled_ring(0.42, 0.565, 0.055, h - 0.055, 0.018, 8, color=COL_GOLD, mat_kind="metal")
    # 8角コーナーのバンパーボルト＆バイオレット発光ガード
    for k in range(8):
        a = (2.0 * math.pi * k) / 8.0 + math.pi / 8.0
        b.add_box((0.06, 0.12, h * 0.56),
                  loc=(math.cos(a) * 0.535, math.sin(a) * 0.535, h * 0.5),
                  rot=(0, 0, a), color=COL_VIOLET, mat_kind="accent", bevel=0.012)

    return b.finalize_and_export(os.path.join(MODELS_DIR, "mid_heavy_guard.glb"), mat_metal, mat_accent)


# ==============================================================================
# 下段パーツ（Bottom / ビット＆エクストリームギヤ）全5種
# 規格: z = 0.0 (接地軸先) 〜 z = 0.21 (中段接続面) ＋ 接続スタッド z = 0.21..0.24
# ==============================================================================

def build_bottom_upper_neck(b: PartBuilder, neck_col=COL_GUNMETAL, collar_col=COL_SILVER):
    """全下段共通の中段接続ロックネック＆防振フランジ"""
    # 中段への差し込みスタッド
    b.add_cylinder(0.115, 0.105, 0.06, 20, loc=(0, 0, 0.215), color=COL_OBSIDIAN, mat_kind="metal")
    # 防振メインカラー
    b.add_beveled_ring(0.10, 0.28, 0.165, 0.212, 0.014, 32, color=collar_col, mat_kind="metal")
    # 上部フランジリング
    b.add_beveled_ring(0.24, 0.34, 0.175, 0.208, 0.010, 32, color=neck_col, mat_kind="metal")


def build_bottom_flat_mode(mat_metal, mat_accent):
    """1. X-FLAT SHIFT: 16歯精密エクストリームギヤ＋ラバーリング付き多段フラット軸"""
    b = PartBuilder("bottom_flat_mode")
    build_bottom_upper_neck(b, neck_col=COL_GUNMETAL, collar_col=COL_SILVER)
    # 旋盤多段フラット軸プロファイル（z = 0.0 .. 0.17）
    prof = [
        (0.0, 0.0),
        (0.135, 0.0),
        (0.145, 0.018),
        (0.145, 0.055),
        (0.115, 0.075),
        (0.165, 0.095),
        (0.165, 0.155),
        (0.14, 0.175),
    ]
    b.add_lathe(prof, 32, color=COL_CHROME, mat_kind="metal", cap_bottom=False)
    # 16歯精密エクストリームギヤ（スタジアム加速レール噛み合い用）
    b.add_gear_teeth(16, 0.158, 0.205, 0.095, 0.155, tooth_arc_ratio=0.46, color=COL_GOLD, mat_kind="metal")
    # モードチェンジ用ラバーグリップリング（エレクトリックシアン）
    b.add_beveled_ring(0.138, 0.168, 0.016, 0.054, 0.008, 32, color=COL_CYAN, mat_kind="accent")
    # 外周フランジ装飾4ピン
    b.add_rivet_ring(4, 0.29, 0.18, pin_r=0.02, pin_h=0.03, color=COL_GOLD)

    return b.finalize_and_export(os.path.join(MODELS_DIR, "bottom_flat_mode.glb"), mat_metal, mat_accent)


def build_bottom_sharp_bearing(mat_metal, mat_accent):
    """2. ORBIT NEEDLE: 12歯精密ギヤ＋露出マイクロベアリング球8粒＋金属シャープ軸"""
    b = PartBuilder("bottom_sharp_bearing")
    build_bottom_upper_neck(b, neck_col=COL_OBSIDIAN, collar_col=COL_GOLD)
    # シャープニードル軸プロファイル（極細先端 z = 0.0）
    prof = [
        (0.0, 0.0),
        (0.022, 0.005),
        (0.068, 0.060),
        (0.115, 0.095),
        (0.152, 0.110),
        (0.152, 0.165),
        (0.13, 0.178),
    ]
    b.add_lathe(prof, 32, color=COL_CHROME, mat_kind="metal", cap_bottom=False)
    # 12歯精密ギヤ
    b.add_gear_teeth(12, 0.146, 0.186, 0.112, 0.162, tooth_arc_ratio=0.44, color=COL_SILVER, mat_kind="metal")
    # 露出ベアリングガードケージ＋マイクロベアリング球8粒
    b.add_beveled_ring(0.125, 0.215, 0.075, 0.108, 0.01, 24, color=COL_EMERALD, mat_kind="accent")
    for k in range(8):
        a = (2.0 * math.pi * k) / 8.0
        b.add_sphere(0.022, 10, 8, loc=(math.cos(a) * 0.168, math.sin(a) * 0.168, 0.072),
                     color=COL_GOLD, mat_kind="metal")

    return b.finalize_and_export(os.path.join(MODELS_DIR, "bottom_sharp_bearing.glb"), mat_metal, mat_accent)


def build_bottom_wide_anchor(mat_metal, mat_accent):
    """3. ANCHOR WIDE: 16歯ヘビーギヤ＋6爪アンカーフランジ＋幅広ステップドフラット軸"""
    b = PartBuilder("bottom_wide_anchor")
    build_bottom_upper_neck(b, neck_col=COL_GUNMETAL, collar_col=COL_GUNMETAL)
    # ワイド安定フラット軸
    prof = [
        (0.0, 0.0),
        (0.175, 0.0),
        (0.188, 0.022),
        (0.188, 0.055),
        (0.145, 0.085),
        (0.172, 0.105),
        (0.172, 0.162),
        (0.14, 0.178),
    ]
    b.add_lathe(prof, 32, color=COL_SILVER, mat_kind="metal", cap_bottom=False)
    # 16歯ヘビーギヤ
    b.add_gear_teeth(16, 0.166, 0.212, 0.105, 0.160, tooth_arc_ratio=0.48, color=COL_GUNMETAL, mat_kind="metal")
    # 6爪アンカーロック・グリップフランジ
    for k in range(6):
        a = (2.0 * math.pi * k) / 6.0
        b.add_box((0.08, 0.042, 0.068),
                  loc=(math.cos(a) * 0.23, math.sin(a) * 0.23, 0.115),
                  rot=(0, 0.25, a), color=COL_GOLD, mat_kind="metal", bevel=0.008)
    b.add_beveled_ring(0.182, 0.212, 0.022, 0.052, 0.008, 32, color=COL_FLARE_ORANGE, mat_kind="accent")

    return b.finalize_and_export(os.path.join(MODELS_DIR, "bottom_wide_anchor.glb"), mat_metal, mat_accent)


def build_bottom_rush_gear(mat_metal, mat_accent):
    """4. RUSH CYCLONE【新規】: 10歯大型ディープエクストリームギヤ＋星型タービン＋細ラバー軸"""
    b = PartBuilder("bottom_rush_gear")
    build_bottom_upper_neck(b, neck_col=COL_OBSIDIAN, collar_col=COL_CRIMSON)
    # 高速加速用細めフラット軸
    prof = [
        (0.0, 0.0),
        (0.108, 0.0),
        (0.118, 0.018),
        (0.118, 0.062),
        (0.148, 0.088),
        (0.148, 0.162),
        (0.13, 0.178),
    ]
    b.add_lathe(prof, 32, color=COL_CHROME, mat_kind="metal", cap_bottom=False)
    # 10歯大型ディープ・エクストリームギヤ（圧倒的噛み合い造形）
    b.add_gear_teeth(10, 0.142, 0.218, 0.086, 0.160, tooth_arc_ratio=0.46, color=COL_CRIMSON, mat_kind="accent")
    # 星型5枚タービンフランジ
    for k in range(5):
        a = (2.0 * math.pi * k) / 5.0
        b.add_box((0.12, 0.036, 0.032),
                  loc=(math.cos(a) * 0.26, math.sin(a) * 0.26, 0.178),
                  rot=(0, -0.12, a + 0.3), color=COL_GOLD, mat_kind="metal", bevel=0.006)
    b.add_beveled_ring(0.112, 0.136, 0.016, 0.056, 0.006, 28, color=COL_RUBBER_DARK, mat_kind="metal")

    return b.finalize_and_export(os.path.join(MODELS_DIR, "bottom_rush_gear.glb"), mat_metal, mat_accent)


def build_bottom_ball_eternal(mat_metal, mat_accent):
    """5. ETERNAL BALL【新規】: 12歯スリムギヤ＋軽量スケルトン6支柱＋ポリッシュ球面ドーム軸"""
    b = PartBuilder("bottom_ball_eternal")
    build_bottom_upper_neck(b, neck_col=COL_SILVER, collar_col=COL_GOLD)
    # 滑らかなポリッシュ球面ドーム軸（低摩擦スタミナ特化）
    b.add_sphere(0.085, 24, 16, loc=(0, 0, 0.082), scale=(1.0, 1.0, 0.96), color=COL_CHROME, mat_kind="metal")
    prof = [
        (0.078, 0.085),
        (0.105, 0.115),
        (0.142, 0.125),
        (0.142, 0.168),
        (0.125, 0.180),
    ]
    b.add_lathe(prof, 32, color=COL_GUNMETAL, mat_kind="metal", cap_bottom=False)
    # 12歯スリムギヤ
    b.add_gear_teeth(12, 0.136, 0.178, 0.122, 0.166, tooth_arc_ratio=0.40, color=COL_GOLD, mat_kind="metal")
    # 軽量スケルトン6支柱ガードシュラウド
    b.add_beveled_ring(0.19, 0.235, 0.088, 0.115, 0.008, 32, color=COL_AMBER, mat_kind="accent")
    for k in range(6):
        a = (2.0 * math.pi * k) / 6.0
        b.add_box((0.028, 0.032, 0.095),
                  loc=(math.cos(a) * 0.225, math.sin(a) * 0.225, 0.145),
                  rot=(0, -0.32, a), color=COL_SILVER, mat_kind="metal", bevel=0.005)

    return b.finalize_and_export(os.path.join(MODELS_DIR, "bottom_ball_eternal.glb"), mat_metal, mat_accent)


# ==============================================================================
# ソシャゲ拡張：SR / SSR 新規11パーツ（TOP 5種・MID 3種・BOT 3種）
# ==============================================================================

def build_top_leviathan(mat_metal, mat_accent):
    """7. LEVIATHAN【SR】: 3枚渦流スパイラルアッパー刃（サファイア×アクア×クローム銀）"""
    b = PartBuilder("top_leviathan")
    build_top_base_chassis(b, z_mid=0.15, primary_col=COL_DEEP_BLUE, accent_col=COL_CYAN)

    for k in range(3):
        base_a = (2.0 * math.pi * k) / 3.0
        secs = []
        steps = 14
        for s in range(steps + 1):
            t = s / steps
            ang = t * math.radians(108.0)
            r_out = 0.50 + 0.275 * (math.sin(t * math.pi * 0.85) ** 0.7)
            slope = 0.055 * (1.0 - t * 0.5)
            secs.append({
                "ang": ang, "r_in": 0.42, "r_out": r_out,
                "z_bot": 0.03, "z_top": 0.24 + 0.055 * math.sin(t * math.pi),
                "slope_z": slope, "chamfer": 0.026,
            })
        b.add_lofted_blade(secs, color=COL_CHROME, mat_kind="metal", angle_offset=base_a)

        # スパイラル水流アクアアーマー
        a_secs = []
        for s in range(9):
            t = s / 8.0
            ang = math.radians(8.0) + t * math.radians(82.0)
            a_secs.append({
                "ang": ang, "r_in": 0.24, "r_out": 0.46 + 0.22 * math.sin(t * math.pi * 0.9),
                "z_bot": 0.20, "z_top": 0.295, "slope_z": 0.02, "chamfer": 0.016,
            })
        b.add_lofted_blade(a_secs, color=COL_CYAN, mat_kind="accent", angle_offset=base_a)

        # 深海サファイアの背びれリブ
        fa = base_a + math.radians(52.0)
        b.add_box((0.28, 0.044, 0.052),
                  loc=(math.cos(fa) * 0.46, math.sin(fa) * 0.46, 0.29),
                  rot=(0.12, -0.08, fa + 0.45), color=COL_DEEP_BLUE, mat_kind="metal", bevel=0.008)

    b.add_rivet_ring(6, 0.37, 0.278, pin_r=0.024, pin_h=0.034, angle_offset=math.radians(30.0), color=COL_CHROME)
    b.add_launcher_hooks(radius=0.295, z=0.265, accent_col=COL_CYAN)
    b.add_gear_chip_base(0.30, bezel_col=COL_CHROME, core_bg_col=COL_DEEP_BLUE,
                         emblem_col=COL_CYAN, ring_accent_col=COL_WHITE_GLOW)
    for k in range(3):
        a = (2.0 * math.pi * k) / 3.0
        b.add_box((0.12, 0.03, 0.024), loc=(math.cos(a) * 0.09, math.sin(a) * 0.09, 0.31),
                  rot=(0, 0, a + 0.65), color=COL_CYAN, mat_kind="accent", bevel=0.005)
    return b.finalize_and_export(os.path.join(MODELS_DIR, "top_leviathan.glb"), mat_metal, mat_accent)


def build_top_garuda(mat_metal, mat_accent):
    """8. GARUDA【SR】: 8枚連装エアロフェザー翼（黄金×白銀×エメラルド高慣性）"""
    b = PartBuilder("top_garuda")
    build_top_base_chassis(b, z_mid=0.155, primary_col=COL_SILVER, accent_col=COL_EMERALD)
    b.add_beveled_ring(0.50, 0.675, 0.032, 0.225, 0.03, 48, color=COL_GOLD, mat_kind="metal")

    for k in range(8):
        base_a = (2.0 * math.pi * k) / 8.0
        secs = []
        for s in range(7):
            t = s / 6.0
            ang = t * math.radians(38.0)
            peak = math.sin(t * math.pi)
            secs.append({
                "ang": ang, "r_in": 0.44, "r_out": 0.64 + 0.095 * (peak ** 0.8),
                "z_bot": 0.07, "z_top": 0.26 + 0.03 * peak,
                "slope_z": 0.015, "chamfer": 0.02,
            })
        b.add_lofted_blade(secs, color=COL_CHROME if k % 2 == 0 else COL_GOLD, mat_kind="metal", angle_offset=base_a)
        fa = base_a + math.radians(19.0)
        b.add_box((0.23, 0.038, 0.04),
                  loc=(math.cos(fa) * 0.48, math.sin(fa) * 0.48, 0.278),
                  rot=(0, -0.05, fa + 0.35), color=COL_EMERALD if k % 2 == 0 else COL_WHITE_GLOW,
                  mat_kind="accent", bevel=0.007)

    b.add_rivet_ring(8, 0.37, 0.28, pin_r=0.02, pin_h=0.032, color=COL_GOLD)
    b.add_launcher_hooks(radius=0.295, z=0.268, accent_col=COL_EMERALD)
    b.add_gear_chip_base(0.302, bezel_col=COL_GOLD, core_bg_col=COL_TEAL,
                         emblem_col=COL_WHITE_GLOW, ring_accent_col=COL_GOLD)
    for k in range(4):
        a = (2.0 * math.pi * k) / 4.0 + math.radians(45.0)
        b.add_box((0.13, 0.026, 0.022), loc=(math.cos(a) * 0.08, math.sin(a) * 0.08, 0.312),
                  rot=(0, 0, a), color=COL_GOLD, mat_kind="metal", bevel=0.004)
    return b.finalize_and_export(os.path.join(MODELS_DIR, "top_garuda.glb"), mat_metal, mat_accent)


def build_top_behemoth(mat_metal, mat_accent):
    """9. BEHEMOTH【SR】: 4枚超極厚重装甲ハンマー刃（ダークブロンズ×マグマレッド×黒鋼）"""
    b = PartBuilder("top_behemoth")
    build_top_base_chassis(b, z_mid=0.165, primary_col=COL_OBSIDIAN, accent_col=COL_DARK_RED)
    b.add_beveled_ring(0.40, 0.58, 0.035, 0.255, 0.026, 36, color=COL_GUNMETAL, mat_kind="metal")

    for k in range(4):
        base_a = (2.0 * math.pi * k) / 4.0
        secs = []
        for s in range(9):
            t = s / 8.0
            ang = t * math.radians(74.0)
            peak = math.sin(t * math.pi)
            secs.append({
                "ang": ang, "r_in": 0.42, "r_out": 0.58 + 0.175 * (peak ** 0.65),
                "z_bot": 0.025, "z_top": 0.265 + 0.055 * peak,
                "slope_z": -0.045 * peak, "chamfer": 0.028,
            })
        b.add_lofted_blade(secs, color=COL_BRONZE, mat_kind="metal", angle_offset=base_a)
        ma = base_a + math.radians(37.0)
        b.add_box((0.26, 0.095, 0.068),
                  loc=(math.cos(ma) * 0.50, math.sin(ma) * 0.50, 0.285),
                  rot=(0, 0.08, ma), color=COL_FLARE_ORANGE, mat_kind="accent", bevel=0.012)

    b.add_rivet_ring(4, 0.37, 0.29, pin_r=0.03, pin_h=0.04, angle_offset=math.radians(37.0), color=COL_GOLD)
    b.add_launcher_hooks(radius=0.295, z=0.275, accent_col=COL_FLARE_ORANGE)
    b.add_gear_chip_base(0.312, bezel_col=COL_BRONZE, core_bg_col=COL_OBSIDIAN,
                         emblem_col=COL_FLARE_ORANGE, ring_accent_col=COL_CRIMSON)
    for side in (-1, 1):
        b.add_box((0.12, 0.04, 0.026), loc=(side * 0.065, 0.0, 0.322),
                  rot=(0, 0, side * 0.4), color=COL_GOLD, mat_kind="metal", bevel=0.005)
    return b.finalize_and_export(os.path.join(MODELS_DIR, "top_behemoth.glb"), mat_metal, mat_accent)


def build_top_chronos(mat_metal, mat_accent):
    """10. CHRONOS-X【SSR】: 6枚非対称クロノスギア＋2重ゴールドフライホイール（ロイヤルゴールド×漆黒×ネオンシアン）"""
    b = PartBuilder("top_chronos")
    build_top_base_chassis(b, z_mid=0.16, primary_col=COL_OBSIDIAN, accent_col=COL_CYAN)
    # 2重ゴールド＆クローム・フライホイール
    b.add_beveled_ring(0.46, 0.62, 0.035, 0.22, 0.026, 48, color=COL_GOLD, mat_kind="metal")
    b.add_beveled_ring(0.56, 0.70, 0.14, 0.265, 0.024, 48, color=COL_OBSIDIAN, mat_kind="metal")

    for k in range(6):
        base_a = (2.0 * math.pi * k) / 6.0
        is_long = (k % 2 == 0)
        secs = []
        for s in range(9):
            t = s / 8.0
            ang = t * math.radians(52.0 if is_long else 44.0)
            peak = math.sin(t * math.pi)
            r_extra = 0.165 if is_long else 0.105
            secs.append({
                "ang": ang, "r_in": 0.44, "r_out": 0.61 + r_extra * (peak ** 0.72),
                "z_bot": 0.035, "z_top": 0.255 + 0.045 * peak,
                "slope_z": (0.042 if is_long else -0.032) * peak, "chamfer": 0.024,
            })
        b.add_lofted_blade(secs, color=COL_GOLD if is_long else COL_CHROME, mat_kind="metal", angle_offset=base_a)

        ga = base_a + math.radians(24.0)
        b.add_box((0.28, 0.042, 0.048),
                  loc=(math.cos(ga) * 0.49, math.sin(ga) * 0.49, 0.292),
                  rot=(0.06, -0.06, ga + 0.25),
                  color=COL_CYAN if is_long else COL_VIOLET, mat_kind="accent", bevel=0.008)

    b.add_gear_teeth(18, 0.34, 0.39, 0.26, 0.295, tooth_arc_ratio=0.45, color=COL_GOLD, mat_kind="metal")
    b.add_rivet_ring(6, 0.43, 0.285, pin_r=0.024, pin_h=0.036, color=COL_CHROME)
    b.add_launcher_hooks(radius=0.295, z=0.272, accent_col=COL_CYAN)
    b.add_gear_chip_base(0.312, bezel_col=COL_GOLD, core_bg_col=COL_OBSIDIAN,
                         emblem_col=COL_CYAN, ring_accent_col=COL_GOLD)
    # 中央時空クロック針3Dレリーフ
    b.add_box((0.15, 0.024, 0.024), loc=(0.04, 0.04, 0.324), rot=(0, 0, math.radians(45)),
              color=COL_WHITE_GLOW, mat_kind="accent", bevel=0.004)
    b.add_box((0.11, 0.028, 0.024), loc=(-0.035, 0.02, 0.324), rot=(0, 0, math.radians(150)),
              color=COL_GOLD, mat_kind="metal", bevel=0.004)
    return b.finalize_and_export(os.path.join(MODELS_DIR, "top_chronos.glb"), mat_metal, mat_accent)


def build_top_bahamut(mat_metal, mat_accent):
    """11. BAHAMUT-Ω【SSR】: 3枚超巨大竜神ダブルアッパー刃（プラチナ×深紅×ロイヤルゴールド×バイオレット）"""
    b = PartBuilder("top_bahamut")
    build_top_base_chassis(b, z_mid=0.16, primary_col=COL_OBSIDIAN, accent_col=COL_VIOLET)

    for k in range(3):
        base_a = (2.0 * math.pi * k) / 3.0
        # 巨大プラチナ竜神アッパー主翼（最大半径 0.79）
        secs = []
        steps = 15
        for s in range(steps + 1):
            t = s / steps
            ang = t * math.radians(106.0)
            if t < 0.62:
                u = t / 0.62
                r_out = 0.52 + 0.275 * (u ** 0.78)
                slope = 0.05 + 0.06 * u
            else:
                u = (t - 0.62) / 0.38
                r_out = 0.795 - 0.25 * (u ** 1.25)
                slope = 0.07 * (1.0 - u)
            secs.append({
                "ang": ang, "r_in": 0.42, "r_out": r_out,
                "z_bot": 0.028, "z_top": 0.25 + 0.075 * math.sin(t * math.pi * 0.9),
                "slope_z": slope, "chamfer": 0.028,
            })
        b.add_lofted_blade(secs, color=COL_CHROME, mat_kind="metal", angle_offset=base_a)

        # 上層深紅＆ゴールド二段竜翼アーマー
        a_secs = []
        for s in range(10):
            t = s / 9.0
            ang = math.radians(8.0) + t * math.radians(84.0)
            a_secs.append({
                "ang": ang, "r_in": 0.24, "r_out": 0.48 + 0.23 * math.sin(t * math.pi * 0.85),
                "z_bot": 0.20, "z_top": 0.305 + 0.025 * math.sin(t * math.pi),
                "slope_z": 0.03, "chamfer": 0.018,
            })
        b.add_lofted_blade(a_secs, color=COL_CRIMSON, mat_kind="accent", angle_offset=base_a)

        # 黄金の竜牙エッジ＆バイオレット結晶
        ga = base_a + math.radians(60.0)
        b.add_box((0.26, 0.052, 0.072),
                  loc=(math.cos(ga) * 0.58, math.sin(ga) * 0.58, 0.26),
                  rot=(0.14, -0.14, ga + 0.32), color=COL_GOLD, mat_kind="metal", bevel=0.012)
        va = base_a + math.radians(32.0)
        b.add_box((0.22, 0.038, 0.048),
                  loc=(math.cos(va) * 0.44, math.sin(va) * 0.44, 0.308),
                  rot=(0, -0.06, va + 0.38), color=COL_VIOLET, mat_kind="accent", bevel=0.008)

    b.add_rivet_ring(6, 0.37, 0.292, pin_r=0.026, pin_h=0.038, color=COL_GOLD)
    b.add_launcher_hooks(radius=0.295, z=0.278, accent_col=COL_GOLD)
    b.add_gear_chip_base(0.32, bezel_col=COL_GOLD, core_bg_col=COL_OBSIDIAN,
                         emblem_col=COL_CRIMSON, ring_accent_col=COL_VIOLET)
    for k in range(3):
        a = (2.0 * math.pi * k) / 3.0 + math.radians(30.0)
        b.add_box((0.14, 0.032, 0.026), loc=(math.cos(a) * 0.09, math.sin(a) * 0.09, 0.332),
                  rot=(0, 0, a + 0.35), color=COL_GOLD, mat_kind="metal", bevel=0.005)
    return b.finalize_and_export(os.path.join(MODELS_DIR, "top_bahamut.glb"), mat_metal, mat_accent)


def build_mid_turbo_65(mat_metal, mat_accent):
    """6. 65 爆速ターボ【SR】(h=0.16): 6枚ジェットタービンフィン＋シアン発光コア"""
    h = 0.16
    b = PartBuilder("mid_turbo_65")
    build_mid_core_hub(b, h, hub_col=COL_DEEP_BLUE, lock_col=COL_CYAN)
    b.add_beveled_ring(0.28, 0.47, 0.015, h - 0.015, 0.016, 36, color=COL_SILVER, mat_kind="metal")
    for k in range(6):
        a = (2.0 * math.pi * k) / 6.0
        t_secs = []
        for s in range(7):
            t = s / 6.0
            ang = t * math.radians(42.0)
            peak = math.sin(t * math.pi)
            t_secs.append({
                "ang": ang, "r_in": 0.38, "r_out": 0.47 + 0.10 * peak,
                "z_bot": 0.022, "z_top": h - 0.022, "slope_z": 0.016, "chamfer": 0.014,
            })
        b.add_lofted_blade(t_secs, color=COL_CHROME, mat_kind="metal", angle_offset=a)
        ra = a + math.radians(21.0)
        b.add_box((0.14, 0.032, 0.026), loc=(math.cos(ra) * 0.45, math.sin(ra) * 0.45, h - 0.016),
                  rot=(0, 0, ra + 0.3), color=COL_CYAN, mat_kind="accent", bevel=0.005)
    return b.finalize_and_export(os.path.join(MODELS_DIR, "mid_turbo_65.glb"), mat_metal, mat_accent)


def build_mid_aegis_80(mat_metal, mat_accent):
    """7. 80 聖盾重装【SR】(h=0.24): 黄金6角シールド重装甲＋エメラルドガード"""
    h = 0.24
    b = PartBuilder("mid_aegis_80")
    build_mid_core_hub(b, h, hub_col=COL_GUNMETAL, lock_col=COL_GOLD)
    b.add_beveled_ring(0.30, 0.55, 0.02, h - 0.02, 0.028, 6, color=COL_GOLD, mat_kind="metal")
    b.add_beveled_ring(0.36, 0.52, 0.06, h - 0.06, 0.02, 12, color=COL_OBSIDIAN, mat_kind="metal")
    for k in range(6):
        a = (2.0 * math.pi * k) / 6.0
        b.add_box((0.08, 0.18, h * 0.62), loc=(math.cos(a) * 0.535, math.sin(a) * 0.535, h * 0.5),
                  rot=(0, 0, a), color=COL_EMERALD, mat_kind="accent", bevel=0.014)
    return b.finalize_and_export(os.path.join(MODELS_DIR, "mid_aegis_80.glb"), mat_metal, mat_accent)


def build_mid_omega_72(mat_metal, mat_accent):
    """8. 72 Ωバースト【SSR】(h=0.20): 3層ロイヤルゴールド＆バイオレットプラズマコア"""
    h = 0.20
    b = PartBuilder("mid_omega_72")
    build_mid_core_hub(b, h, hub_col=COL_OBSIDIAN, lock_col=COL_GOLD)
    b.add_beveled_ring(0.28, 0.52, 0.015, 0.075, 0.016, 36, color=COL_GOLD, mat_kind="metal")
    b.add_beveled_ring(0.30, 0.55, 0.072, 0.128, 0.016, 36, color=COL_VIOLET, mat_kind="accent")
    b.add_beveled_ring(0.28, 0.52, 0.125, h - 0.015, 0.016, 36, color=COL_CHROME, mat_kind="metal")
    b.add_gear_teeth(12, 0.50, 0.575, 0.04, h - 0.04, tooth_arc_ratio=0.42, color=COL_GOLD, mat_kind="metal")
    return b.finalize_and_export(os.path.join(MODELS_DIR, "mid_omega_72.glb"), mat_metal, mat_accent)


def build_bottom_spike_metal(mat_metal, mat_accent):
    """6. METAL SPIKE【SR】: 超細金属スパイク軸＋14歯クロームギヤ＋サファイアリング"""
    b = PartBuilder("bottom_spike_metal")
    build_bottom_upper_neck(b, neck_col=COL_DEEP_BLUE, collar_col=COL_CHROME)
    prof = [
        (0.0, 0.0), (0.016, 0.004), (0.055, 0.068),
        (0.11, 0.105), (0.148, 0.118), (0.148, 0.168), (0.125, 0.180),
    ]
    b.add_lathe(prof, 32, color=COL_CHROME, mat_kind="metal", cap_bottom=False)
    b.add_gear_teeth(14, 0.142, 0.185, 0.116, 0.165, tooth_arc_ratio=0.42, color=COL_SILVER, mat_kind="metal")
    b.add_beveled_ring(0.145, 0.215, 0.095, 0.122, 0.01, 28, color=COL_CYAN, mat_kind="accent")
    return b.finalize_and_export(os.path.join(MODELS_DIR, "bottom_spike_metal.glb"), mat_metal, mat_accent)


def build_bottom_xtreme_rubber(mat_metal, mat_accent):
    """7. X-RUBBER【SR】: 極太ラバーフラット軸＋14歯ゴールド大型ギヤ＋クリムゾンラバー"""
    b = PartBuilder("bottom_xtreme_rubber")
    build_bottom_upper_neck(b, neck_col=COL_OBSIDIAN, collar_col=COL_GOLD)
    prof = [
        (0.0, 0.0), (0.165, 0.0), (0.178, 0.022), (0.178, 0.065),
        (0.155, 0.092), (0.165, 0.162), (0.135, 0.178),
    ]
    b.add_lathe(prof, 32, color=COL_RUBBER_DARK, mat_kind="metal", cap_bottom=False)
    b.add_beveled_ring(0.168, 0.195, 0.015, 0.062, 0.008, 32, color=COL_CRIMSON, mat_kind="accent")
    b.add_gear_teeth(14, 0.158, 0.222, 0.092, 0.160, tooth_arc_ratio=0.46, color=COL_GOLD, mat_kind="metal")
    return b.finalize_and_export(os.path.join(MODELS_DIR, "bottom_xtreme_rubber.glb"), mat_metal, mat_accent)


def build_bottom_bearing_gold(mat_metal, mat_accent):
    """8. GOLD BEARING【SSR】: 黄金ベアリング内蔵ポリッシュ軸＋12粒ベアリング球＋黄金シュラウド"""
    b = PartBuilder("bottom_bearing_gold")
    build_bottom_upper_neck(b, neck_col=COL_OBSIDIAN, collar_col=COL_GOLD)
    b.add_sphere(0.072, 24, 16, loc=(0, 0, 0.068), scale=(1.0, 1.0, 0.96), color=COL_GOLD, mat_kind="metal")
    prof = [
        (0.065, 0.072), (0.10, 0.108), (0.145, 0.122), (0.145, 0.168), (0.125, 0.180),
    ]
    b.add_lathe(prof, 32, color=COL_CHROME, mat_kind="metal", cap_bottom=False)
    b.add_gear_teeth(12, 0.138, 0.184, 0.120, 0.166, tooth_arc_ratio=0.42, color=COL_GOLD, mat_kind="metal")
    b.add_beveled_ring(0.185, 0.245, 0.085, 0.115, 0.01, 32, color=COL_VIOLET, mat_kind="accent")
    for k in range(12):
        a = (2.0 * math.pi * k) / 12.0
        b.add_sphere(0.020, 10, 8, loc=(math.cos(a) * 0.162, math.sin(a) * 0.162, 0.088),
                     color=COL_GOLD, mat_kind="metal")
    return b.finalize_and_export(os.path.join(MODELS_DIR, "bottom_bearing_gold.glb"), mat_metal, mat_accent)


# ==============================================================================
# メイン一括生成＆極座標プロファイル JSON 同期（全27パーツ）
# ==============================================================================

TOP_SPECS = [
    ("top_drake", "Drake Vortex", "models/top_drake.glb", "N", 1.05, 0.94, build_top_drake),
    ("top_titan", "Titan Overlord", "models/top_titan.glb", "N", 1.24, 1.08, build_top_titan),
    ("top_aegis", "Aegis Fortress", "models/top_aegis.glb", "N", 1.18, 1.24, build_top_aegis),
    ("top_valkyrie", "Valkyrie Phantom", "models/top_valkyrie.glb", "R", 1.10, 0.92, build_top_valkyrie),
    ("top_phoenix", "Phoenix Flare", "models/top_phoenix.glb", "R", 1.16, 1.30, build_top_phoenix),
    ("top_cerberus", "Cerberus Fang", "models/top_cerberus.glb", "R", 1.32, 0.98, build_top_cerberus),
    ("top_leviathan", "Leviathan Vortex", "models/top_leviathan.glb", "SR", 1.18, 1.06, build_top_leviathan),
    ("top_garuda", "Garuda Wing", "models/top_garuda.glb", "SR", 1.14, 1.36, build_top_garuda),
    ("top_behemoth", "Behemoth Hammer", "models/top_behemoth.glb", "SR", 1.42, 1.04, build_top_behemoth),
    ("top_chronos", "Chronos-X", "models/top_chronos.glb", "SSR", 1.32, 1.34, build_top_chronos),
    ("top_bahamut", "Bahamut-Omega", "models/top_bahamut.glb", "SSR", 1.36, 1.14, build_top_bahamut),
]

MID_SPECS = [
    ("mid_low_spring", build_mid_low_spring),
    ("mid_std_ring", build_mid_std_ring),
    ("mid_high_wing", build_mid_high_wing),
    ("mid_ultra_low", build_mid_ultra_low),
    ("mid_heavy_guard", build_mid_heavy_guard),
    ("mid_turbo_65", build_mid_turbo_65),
    ("mid_aegis_80", build_mid_aegis_80),
    ("mid_omega_72", build_mid_omega_72),
]

BOTTOM_SPECS = [
    ("bottom_flat_mode", build_bottom_flat_mode),
    ("bottom_sharp_bearing", build_bottom_sharp_bearing),
    ("bottom_wide_anchor", build_bottom_wide_anchor),
    ("bottom_rush_gear", build_bottom_rush_gear),
    ("bottom_ball_eternal", build_bottom_ball_eternal),
    ("bottom_spike_metal", build_bottom_spike_metal),
    ("bottom_xtreme_rubber", build_bottom_xtreme_rubber),
    ("bottom_bearing_gold", build_bottom_bearing_gold),
]


def run_all():
    summary = []

    # 1. 上段11種（GLB出力＋72分割極座標プロファイルJSON同期＋rarity付与）
    for pid, name, model_path, rarity, mass, inertia, fn in TOP_SPECS:
        clear_scene()
        mat_metal, mat_accent = create_aaa_materials()
        objs = fn(mat_metal, mat_accent)
        profile = extract_polar_profile_from_objects(objs, segments=72, fallback_radius=0.68)
        upsert_top_part_json(
            TOP_JSON_PATH,
            {
                "id": pid,
                "name": name,
                "modelPath": model_path,
                "rarity": rarity,
                "mass": mass,
                "inertia": inertia,
                "profile": profile,
            },
        )
        glb_size = os.path.getsize(os.path.join(MODELS_DIR, f"{pid}.glb"))
        r_min = min(profile["radius"])
        r_max = max(profile["radius"])
        s_min = min(profile["slopeAngle"])
        s_max = max(profile["slopeAngle"])
        summary.append(
            f"TOP [{rarity}] {pid}: {glb_size // 1024}KB | r=[{r_min:.3f}..{r_max:.3f}] slope=[{s_min:.3f}..{s_max:.3f}]"
        )

    # 2. 中段8種
    for pid, fn in MID_SPECS:
        clear_scene()
        mat_metal, mat_accent = create_aaa_materials()
        fn(mat_metal, mat_accent)
        glb_size = os.path.getsize(os.path.join(MODELS_DIR, f"{pid}.glb"))
        summary.append(f"MID {pid}: {glb_size // 1024}KB")

    # 3. 下段8種
    for pid, fn in BOTTOM_SPECS:
        clear_scene()
        mat_metal, mat_accent = create_aaa_materials()
        fn(mat_metal, mat_accent)
        glb_size = os.path.getsize(os.path.join(MODELS_DIR, f"{pid}.glb"))
        summary.append(f"BOT {pid}: {glb_size // 1024}KB")

    print("=== AAA 27 PARTS BUILD COMPLETE ===")
    for line in summary:
        print(line)


if __name__ == "__main__":
    run_all()
