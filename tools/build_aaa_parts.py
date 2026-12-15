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
THUMBS_DIR = os.path.join(PROJECT_ROOT, "public", "thumbs")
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


# 落ち着いた工業・精密鍛造メタルパレット（派手さを抑え質感と構造美で魅せる）
COL_CHROME = rgba(0.80, 0.83, 0.87)        # CNC切削サテンシルバー
COL_SILVER = rgba(0.64, 0.68, 0.72)        # ブラッシュドスチール
COL_STEEL_MID = rgba(0.46, 0.50, 0.55)     # 量産鋳造スチール（N向け）
COL_GUNMETAL = rgba(0.24, 0.27, 0.32)      # ダークチタン・ガンメタル
COL_OBSIDIAN = rgba(0.12, 0.14, 0.17)      # マットカーボンブラック
COL_GOLD = rgba(0.78, 0.66, 0.40)          # 控えめなシャンパンゴールド（SSR・高級アクセント）
COL_BRONZE = rgba(0.60, 0.45, 0.30)        # サテンブロンズ

# 彩度を抑えたアルマイト＆マット樹脂アクセント
COL_SLATE_BLUE = rgba(0.26, 0.42, 0.56)    # N向け：落ち着いたスチールブルー
COL_OXIDE_RED = rgba(0.54, 0.24, 0.25)     # N向け：落ち着いた酸化レッド
COL_SAGE_TEAL = rgba(0.26, 0.46, 0.42)     # N向け：落ち着いたセージグリーン
COL_CYAN = rgba(0.16, 0.54, 0.68)          # SR/SSR向け：ディープマシンドシアン
COL_DEEP_BLUE = rgba(0.14, 0.32, 0.56)     # R/SR向け：ディープコバルト
COL_CRIMSON = rgba(0.68, 0.18, 0.22)       # R/SR向け：アルマイトクリムゾン
COL_DARK_RED = rgba(0.42, 0.14, 0.16)      # 暗紅アルマイト
COL_EMERALD = rgba(0.16, 0.52, 0.39)       # R/SR向け：ディープエメラルド
COL_TEAL = rgba(0.14, 0.38, 0.36)          # ダークティール
COL_FLARE_ORANGE = rgba(0.74, 0.38, 0.16)  # R/SR向け：バーントアンバー
COL_AMBER = rgba(0.74, 0.54, 0.24)         # ウォームアンバー
COL_VIOLET = rgba(0.40, 0.26, 0.58)        # SSR向け：スモークアメジスト
COL_WHITE_GLOW = rgba(0.84, 0.87, 0.90)    # 落ち着いたアイボリーシルバー
COL_RUBBER_DARK = rgba(0.15, 0.16, 0.19)   # マットラバー
COL_POM_CREAM = rgba(0.76, 0.74, 0.68)     # 摺動POM樹脂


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
    for cam in list(bpy.data.cameras):
        bpy.data.cameras.remove(cam, do_unlink=True)
    for lgt in list(bpy.data.lights):
        bpy.data.lights.remove(lgt, do_unlink=True)


def create_aaa_materials():
    """
    2マテリアル構成（精密工業メタリック＋マットアルマイト仕上げ）:
    - Mat_ForgeMetal: サテン切削メタル（Metallic 0.84, Roughness 0.30, Coat 0.14）
    - Mat_CoreAccent: マットアルマイト／硬質樹脂（Metallic 0.22, Roughness 0.36, Coat 0.28, Emission 0.0）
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

    bsdf.inputs["Metallic"].default_value = 0.84
    bsdf.inputs["Roughness"].default_value = 0.30
    if "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = 0.14
        bsdf.inputs["Coat Roughness"].default_value = 0.20
    nt.links.new(vcol.outputs["Color"], bsdf.inputs["Base Color"])
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    # 2. Mat_CoreAccent（落ち着いたアルマイト・硬質樹脂仕上げ）
    mat_accent = bpy.data.materials.new(name="Mat_CoreAccent")
    mat_accent.use_nodes = True
    nt2 = mat_accent.node_tree
    nt2.nodes.clear()
    out2 = nt2.nodes.new("ShaderNodeOutputMaterial")
    bsdf2 = nt2.nodes.new("ShaderNodeBsdfPrincipled")
    vcol2 = nt2.nodes.new("ShaderNodeVertexColor")
    vcol2.layer_name = "Col"

    bsdf2.inputs["Metallic"].default_value = 0.22
    bsdf2.inputs["Roughness"].default_value = 0.36
    if "Coat Weight" in bsdf2.inputs:
        bsdf2.inputs["Coat Weight"].default_value = 0.28
        bsdf2.inputs["Coat Roughness"].default_value = 0.18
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

    def add_simple_center_cap(self, z_top, rim_col=COL_STEEL_MID, cap_col=COL_OBSIDIAN, accent_col=COL_SLATE_BLUE):
        """Nパーツ用：余計な装飾のない機能的フラットキャップ（量産型）"""
        self.add_beveled_ring(0.175, 0.222, z_top - 0.055, z_top + 0.004, 0.010, 24,
                              color=rim_col, mat_kind="metal")
        self.add_cylinder(0.180, 0.180, 0.040, 24, loc=(0, 0, z_top - 0.022),
                          color=cap_col, mat_kind="metal")
        self.add_cylinder(0.068, 0.068, 0.014, 6, loc=(0, 0, z_top + 0.002),
                          color=accent_col, mat_kind="accent")

    def add_gear_chip_base(self, z_top, bezel_col, core_bg_col, emblem_col, ring_accent_col, detailed=True):
        """中央ギアチップ（Rはクリーンベゼル、SR/SSRは精密ノッチ付き時計ベゼル）"""
        self.add_beveled_ring(0.185, 0.232, z_top - 0.068, z_top + 0.010, 0.013, 32,
                              color=bezel_col, mat_kind="metal")
        if detailed:
            self.add_gear_teeth(12, 0.226, 0.242, z_top - 0.045, z_top + 0.004,
                                tooth_arc_ratio=0.42, color=bezel_col, mat_kind="metal")
        self.add_cylinder(0.190, 0.190, 0.048, 32, loc=(0, 0, z_top - 0.024),
                          color=core_bg_col, mat_kind="metal")
        self.add_beveled_ring(0.162, 0.182, z_top - 0.002, z_top + 0.014, 0.006, 32,
                              color=ring_accent_col, mat_kind="accent")
        self.add_sphere(0.044, 16, 10, loc=(0, 0, z_top + 0.010), scale=(1.0, 1.0, 0.38),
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

def build_top_base_chassis(b: PartBuilder, z_mid=0.14, primary_col=COL_GUNMETAL, accent_col=None):
    """全上段パーツ共通のベースシャーシ（Nは単色シンプル、R以上は中層スリット差し色）"""
    b.add_beveled_ring(0.18, 0.44, 0.0, 0.075, 0.014, 32, color=COL_OBSIDIAN, mat_kind="metal")
    b.add_beveled_ring(0.20, 0.49, 0.055, z_mid + 0.055, 0.016, 32, color=primary_col, mat_kind="metal")
    if accent_col is not None:
        b.add_beveled_ring(0.32, 0.475, z_mid + 0.032, z_mid + 0.078, 0.012, 32, color=accent_col, mat_kind="accent")


def build_top_drake(mat_metal, mat_accent):
    """1. DRAKE【N・量産型】: シンプルな3枚鋳造アッパー刃（無塗装スチール×ダークグレー×控えめブルー）"""
    b = PartBuilder("top_drake")
    build_top_base_chassis(b, z_mid=0.14, primary_col=COL_GUNMETAL, accent_col=None)

    for k in range(3):
        base_a = (2.0 * math.pi * k) / 3.0
        secs = []
        steps = 10
        for s in range(steps + 1):
            t = s / steps
            ang = t * math.radians(96.0)
            if t < 0.65:
                u = t / 0.65
                r_out = 0.50 + 0.25 * (u ** 0.85)
                slope = 0.04 + 0.05 * u
            else:
                u = (t - 0.65) / 0.35
                r_out = 0.75 - 0.24 * (u ** 1.3)
                slope = 0.06 * (1.0 - u)
            secs.append({
                "ang": ang, "r_in": 0.43, "r_out": r_out,
                "z_bot": 0.04, "z_top": 0.22 + 0.045 * math.sin(t * math.pi),
                "slope_z": slope, "chamfer": 0.024,
            })
        b.add_lofted_blade(secs, color=COL_SILVER, mat_kind="metal", angle_offset=base_a)

    b.add_launcher_hooks(radius=0.295, z=0.225, accent_col=COL_SLATE_BLUE)
    b.add_simple_center_cap(0.242, rim_col=COL_STEEL_MID, cap_col=COL_OBSIDIAN, accent_col=COL_SLATE_BLUE)
    return b.finalize_and_export(os.path.join(MODELS_DIR, "top_drake.glb"), mat_metal, mat_accent)


def build_top_titan(mat_metal, mat_accent):
    """2. TITAN【N・量産型】: 無骨な5枚ブロック型スマッシュ刃（鋳鉄グレー×スチール×暗紅キャップ）"""
    b = PartBuilder("top_titan")
    build_top_base_chassis(b, z_mid=0.145, primary_col=COL_OBSIDIAN, accent_col=None)
    b.add_beveled_ring(0.40, 0.54, 0.05, 0.225, 0.020, 32, color=COL_GUNMETAL, mat_kind="metal")

    for k in range(5):
        base_a = (2.0 * math.pi * k) / 5.0
        secs = []
        steps = 8
        for s in range(steps + 1):
            t = s / steps
            ang = t * math.radians(60.0)
            peak = math.sin(t * math.pi)
            secs.append({
                "ang": ang, "r_in": 0.44, "r_out": 0.55 + 0.155 * (peak ** 0.72),
                "z_bot": 0.035, "z_top": 0.23 + 0.03 * peak,
                "slope_z": -0.05 * (0.4 + 0.6 * peak), "chamfer": 0.022,
            })
        b.add_lofted_blade(secs, color=COL_STEEL_MID, mat_kind="metal", angle_offset=base_a)

    b.add_launcher_hooks(radius=0.295, z=0.232, accent_col=COL_OXIDE_RED)
    b.add_simple_center_cap(0.250, rim_col=COL_GUNMETAL, cap_col=COL_OBSIDIAN, accent_col=COL_OXIDE_RED)
    return b.finalize_and_export(os.path.join(MODELS_DIR, "top_titan.glb"), mat_metal, mat_accent)


def build_top_aegis(mat_metal, mat_accent):
    """3. AEGIS【N・量産型】: シンプルな真円鋳造リング＋6箇所切り欠き（アルミ銀×ガンメタル×セージ）"""
    b = PartBuilder("top_aegis")
    build_top_base_chassis(b, z_mid=0.145, primary_col=COL_GUNMETAL, accent_col=None)
    b.add_beveled_ring(0.48, 0.68, 0.04, 0.235, 0.032, 40, color=COL_SILVER, mat_kind="metal")
    b.add_beveled_ring(0.24, 0.50, 0.15, 0.245, 0.020, 36, color=COL_GUNMETAL, mat_kind="metal")

    for k in range(6):
        a = (2.0 * math.pi * k) / 6.0
        b.add_box((0.12, 0.06, 0.08),
                  loc=(math.cos(a) * 0.60, math.sin(a) * 0.60, 0.175),
                  rot=(0, 0, a), color=COL_STEEL_MID, mat_kind="metal", bevel=0.012)

    b.add_launcher_hooks(radius=0.295, z=0.245, accent_col=COL_SAGE_TEAL)
    b.add_simple_center_cap(0.258, rim_col=COL_SILVER, cap_col=COL_OBSIDIAN, accent_col=COL_SAGE_TEAL)
    return b.finalize_and_export(os.path.join(MODELS_DIR, "top_aegis.glb"), mat_metal, mat_accent)


def build_top_valkyrie(mat_metal, mat_accent):
    """4. VALKYRIE【R・カスタム】: 4枚二段連撃スラッシュ刃（切削シルバー×ダークチタン×深紅アルマイト）"""
    b = PartBuilder("top_valkyrie")
    build_top_base_chassis(b, z_mid=0.145, primary_col=COL_GUNMETAL, accent_col=COL_DARK_RED)

    for k in range(4):
        base_a = (2.0 * math.pi * k) / 4.0
        secs = []
        steps = 12
        for s in range(steps + 1):
            t = s / steps
            ang = t * math.radians(74.0)
            if t < 0.52:
                u = t / 0.52
                r_out = 0.50 + 0.25 * (u ** 0.78)
                slope = 0.035 + 0.042 * u
            elif t < 0.72:
                u = (t - 0.52) / 0.20
                r_out = 0.75 - 0.13 * u
                slope = 0.02
            else:
                u = (t - 0.72) / 0.28
                r_out = 0.62 + 0.075 * math.sin(u * math.pi)
                slope = -0.022
            secs.append({
                "ang": ang, "r_in": 0.42, "r_out": r_out,
                "z_bot": 0.038 + 0.025 * (1.0 - t),
                "z_top": 0.225 + 0.055 * math.sin(t * math.pi * 0.9),
                "slope_z": slope, "chamfer": 0.024,
            })
        b.add_lofted_blade(secs, color=COL_CHROME, mat_kind="metal", angle_offset=base_a)

        # 上層に1色だけの落ち着いたアルマイトトリム
        wing_secs = []
        for s in range(7):
            t = s / 6.0
            ang = math.radians(8.0) + t * math.radians(52.0)
            wing_secs.append({
                "ang": ang, "r_in": 0.25, "r_out": 0.44 + 0.19 * (math.sin(t * math.pi * 0.85) ** 0.85),
                "z_bot": 0.20, "z_top": 0.268, "slope_z": 0.016, "chamfer": 0.014,
            })
        b.add_lofted_blade(wing_secs, color=COL_CRIMSON, mat_kind="accent", angle_offset=base_a)

    b.add_rivet_ring(4, 0.365, 0.260, pin_r=0.022, pin_h=0.028, angle_offset=math.radians(45.0), color=COL_SILVER)
    b.add_launcher_hooks(radius=0.295, z=0.254, accent_col=COL_CRIMSON)
    b.add_gear_chip_base(0.280, bezel_col=COL_SILVER, core_bg_col=COL_OBSIDIAN,
                         emblem_col=COL_CRIMSON, ring_accent_col=COL_DARK_RED, detailed=False)
    return b.finalize_and_export(os.path.join(MODELS_DIR, "top_valkyrie.glb"), mat_metal, mat_accent)


def build_top_phoenix(mat_metal, mat_accent):
    """5. PHOENIX【R・カスタム】: 6枚流線ウィング＋外周フライホイール（ダークガンメタル×ブロンズ×バーントアンバー）"""
    b = PartBuilder("top_phoenix")
    build_top_base_chassis(b, z_mid=0.15, primary_col=COL_OBSIDIAN, accent_col=COL_FLARE_ORANGE)
    b.add_beveled_ring(0.52, 0.665, 0.032, 0.205, 0.028, 44, color=COL_BRONZE, mat_kind="metal")

    for k in range(6):
        base_a = (2.0 * math.pi * k) / 6.0
        secs = []
        steps = 9
        for s in range(steps + 1):
            t = s / steps
            ang = t * math.radians(50.0)
            wave = math.sin(t * math.pi)
            secs.append({
                "ang": ang, "r_in": 0.44, "r_out": 0.62 + 0.11 * (wave ** 0.78),
                "z_bot": 0.08, "z_top": 0.245 + 0.03 * wave,
                "slope_z": 0.02 * math.cos(t * math.pi), "chamfer": 0.020,
            })
        b.add_lofted_blade(secs, color=COL_GUNMETAL, mat_kind="metal", angle_offset=base_a)

        fa = base_a + math.radians(24.0)
        b.add_box((0.23, 0.044, 0.036),
                  loc=(math.cos(fa) * 0.47, math.sin(fa) * 0.47, 0.260),
                  rot=(0.05, -0.04, fa + 0.38), color=COL_FLARE_ORANGE, mat_kind="accent", bevel=0.008)

    b.add_rivet_ring(6, 0.37, 0.266, pin_r=0.020, pin_h=0.028, angle_offset=math.radians(15.0), color=COL_SILVER)
    b.add_launcher_hooks(radius=0.295, z=0.258, accent_col=COL_FLARE_ORANGE)
    b.add_gear_chip_base(0.284, bezel_col=COL_BRONZE, core_bg_col=COL_OBSIDIAN,
                         emblem_col=COL_FLARE_ORANGE, ring_accent_col=COL_AMBER, detailed=False)
    return b.finalize_and_export(os.path.join(MODELS_DIR, "top_phoenix.glb"), mat_metal, mat_accent)


def build_top_cerberus(mat_metal, mat_accent):
    """6. CERBERUS【R・カスタム】: 2枚極厚ヘビーハンマー刃（漆黒×切削シルバー×ディープエメラルド）"""
    b = PartBuilder("top_cerberus")
    build_top_base_chassis(b, z_mid=0.155, primary_col=COL_OBSIDIAN, accent_col=COL_TEAL)

    for k in range(2):
        base_a = k * math.pi
        secs = []
        steps = 14
        for s in range(steps + 1):
            t = s / steps
            ang = t * math.radians(120.0)
            if t < 0.58:
                u = t / 0.58
                r_out = 0.54 + 0.235 * (u ** 0.75)
                slope = 0.04 + 0.05 * u
            else:
                u = (t - 0.58) / 0.42
                r_out = 0.775 - 0.23 * (u ** 1.15)
                slope = 0.045 * (1.0 - u)
            secs.append({
                "ang": ang, "r_in": 0.42, "r_out": r_out,
                "z_bot": 0.028, "z_top": 0.245 + 0.055 * math.sin(t * math.pi),
                "slope_z": slope, "chamfer": 0.026,
            })
        b.add_lofted_blade(secs, color=COL_GUNMETAL, mat_kind="metal", angle_offset=base_a)

        na = base_a + math.radians(66.0)
        b.add_box((0.17, 0.135, 0.175),
                  loc=(math.cos(na) * 0.64, math.sin(na) * 0.64, 0.170),
                  rot=(0.10, -0.12, na + 0.2), color=COL_CHROME, mat_kind="metal", bevel=0.020)

        fa = base_a + math.radians(52.0)
        b.add_box((0.25, 0.040, 0.040),
                  loc=(math.cos(fa) * 0.47, math.sin(fa) * 0.47, 0.272),
                  rot=(0.04, -0.05, fa + 0.22), color=COL_EMERALD, mat_kind="accent", bevel=0.008)

        sub_secs = []
        for s in range(7):
            t = s / 6.0
            ang = math.radians(124.0) + t * math.radians(46.0)
            peak = math.sin(t * math.pi)
            sub_secs.append({
                "ang": ang, "r_in": 0.44, "r_out": 0.54 + 0.10 * (peak ** 0.75),
                "z_bot": 0.055, "z_top": 0.205 + 0.025 * peak, "slope_z": -0.022, "chamfer": 0.016,
            })
        b.add_lofted_blade(sub_secs, color=COL_SILVER, mat_kind="metal", angle_offset=base_a)

    b.add_rivet_ring(4, 0.37, 0.274, pin_r=0.022, pin_h=0.030, angle_offset=math.radians(30.0), color=COL_SILVER)
    b.add_launcher_hooks(radius=0.295, z=0.264, accent_col=COL_EMERALD)
    b.add_gear_chip_base(0.292, bezel_col=COL_GUNMETAL, core_bg_col=COL_OBSIDIAN,
                         emblem_col=COL_EMERALD, ring_accent_col=COL_TEAL, detailed=False)
    return b.finalize_and_export(os.path.join(MODELS_DIR, "top_cerberus.glb"), mat_metal, mat_accent)


# ==============================================================================
# 中段パーツ（Mid / ラチェット＆ギミックコア）全5種
# ==============================================================================

def build_mid_core_hub(b: PartBuilder, h: float, hub_col=COL_GUNMETAL, lock_col=COL_SILVER):
    """全中段共通の中央ロックシリンダー＆精密ラチェット歯"""
    b.add_beveled_ring(0.11, 0.25, 0.0, h, 0.013, 32, color=hub_col, mat_kind="metal")
    b.add_beveled_ring(0.22, 0.34, h * 0.16, h * 0.84, 0.014, 32, color=COL_OBSIDIAN, mat_kind="metal")
    b.add_gear_teeth(8, 0.18, 0.23, h - 0.022, h + 0.010, tooth_arc_ratio=0.45, color=lock_col, mat_kind="metal")
    b.add_gear_teeth(8, 0.16, 0.20, -0.010, 0.016, tooth_arc_ratio=0.45, color=lock_col, mat_kind="metal")


def build_mid_low_spring(mat_metal, mat_accent):
    """1. 低 60【N・量産型】(h=0.14): シンプルな3突起低重心スチールリング"""
    h = 0.14
    b = PartBuilder("mid_low_spring")
    build_mid_core_hub(b, h, hub_col=COL_STEEL_MID, lock_col=COL_STEEL_MID)
    b.add_beveled_ring(0.32, 0.46, 0.016, h - 0.016, 0.016, 32, color=COL_SILVER, mat_kind="metal")

    for k in range(3):
        a = (2.0 * math.pi * k) / 3.0
        b.add_box((0.085, 0.15, h * 0.72),
                  loc=(math.cos(a) * 0.47, math.sin(a) * 0.47, h * 0.5),
                  rot=(0, 0, a), color=COL_SLATE_BLUE, mat_kind="accent", bevel=0.012)
    return b.finalize_and_export(os.path.join(MODELS_DIR, "mid_low_spring.glb"), mat_metal, mat_accent)


def build_mid_std_ring(mat_metal, mat_accent):
    """2. 中 70・持久【N・量産型】(h=0.20): クリーンな円形バランスリング（無装飾・機能美）"""
    h = 0.20
    b = PartBuilder("mid_std_ring")
    build_mid_core_hub(b, h, hub_col=COL_GUNMETAL, lock_col=COL_SILVER)
    b.add_beveled_ring(0.32, 0.51, 0.024, h - 0.024, 0.022, 36, color=COL_SILVER, mat_kind="metal")
    b.add_beveled_ring(0.46, 0.535, h * 0.34, h * 0.66, 0.012, 36, color=COL_SAGE_TEAL, mat_kind="accent")
    return b.finalize_and_export(os.path.join(MODELS_DIR, "mid_std_ring.glb"), mat_metal, mat_accent)


def build_mid_high_wing(mat_metal, mat_accent):
    """3. 超高 85【R・カスタム】(h=0.27): 上下2段リング＋4枚スラントエアロウイング"""
    h = 0.27
    b = PartBuilder("mid_high_wing")
    build_mid_core_hub(b, h, hub_col=COL_GUNMETAL, lock_col=COL_SILVER)
    b.add_beveled_ring(0.28, 0.43, 0.02, 0.095, 0.016, 36, color=COL_SILVER, mat_kind="metal")
    b.add_beveled_ring(0.28, 0.46, 0.165, h - 0.02, 0.016, 36, color=COL_GUNMETAL, mat_kind="metal")

    for k in range(4):
        a = (2.0 * math.pi * k) / 4.0
        b.add_cylinder(0.026, 0.026, h * 0.74, 10,
                       loc=(math.cos(a) * 0.39, math.sin(a) * 0.39, h * 0.5),
                       color=COL_SILVER, mat_kind="metal")
        wa = a + math.radians(18.0)
        b.add_box((0.22, 0.068, 0.085),
                  loc=(math.cos(wa) * 0.48, math.sin(wa) * 0.48, h * 0.56),
                  rot=(0.16, -0.12, wa + 0.40), color=COL_CHROME, mat_kind="metal", bevel=0.012)
        b.add_box((0.18, 0.026, 0.028),
                  loc=(math.cos(wa) * 0.50, math.sin(wa) * 0.50, h * 0.70),
                  rot=(0.16, -0.12, wa + 0.40), color=COL_FLARE_ORANGE, mat_kind="accent", bevel=0.006)
    return b.finalize_and_export(os.path.join(MODELS_DIR, "mid_high_wing.glb"), mat_metal, mat_accent)


def build_mid_ultra_low(mat_metal, mat_accent):
    """4. 超低 55【R・カスタム】(h=0.12): 超低重心5枚アンダーブレード"""
    h = 0.12
    b = PartBuilder("mid_ultra_low")
    build_mid_core_hub(b, h, hub_col=COL_OBSIDIAN, lock_col=COL_SILVER)
    b.add_beveled_ring(0.28, 0.45, 0.012, h - 0.012, 0.015, 36, color=COL_GUNMETAL, mat_kind="metal")

    for k in range(5):
        a = (2.0 * math.pi * k) / 5.0
        u_secs = []
        for s in range(7):
            t = s / 6.0
            ang = t * math.radians(46.0)
            peak = math.sin(t * math.pi)
            u_secs.append({
                "ang": ang, "r_in": 0.36, "r_out": 0.44 + 0.10 * (peak ** 0.7),
                "z_bot": 0.018, "z_top": h - 0.018, "slope_z": 0.016, "chamfer": 0.014,
            })
        b.add_lofted_blade(u_secs, color=COL_CHROME, mat_kind="metal", angle_offset=a)
        ra = a + math.radians(23.0)
        b.add_box((0.12, 0.028, 0.020),
                  loc=(math.cos(ra) * 0.42, math.sin(ra) * 0.42, h - 0.014),
                  rot=(0, 0, ra + 0.32), color=COL_CRIMSON, mat_kind="accent", bevel=0.005)
    return b.finalize_and_export(os.path.join(MODELS_DIR, "mid_ultra_low.glb"), mat_metal, mat_accent)


def build_mid_heavy_guard(mat_metal, mat_accent):
    """5. 重 75・重量【R・カスタム】(h=0.19): 8角重装甲ウェイトリング"""
    h = 0.19
    b = PartBuilder("mid_heavy_guard")
    build_mid_core_hub(b, h, hub_col=COL_SILVER, lock_col=COL_GUNMETAL)
    b.add_beveled_ring(0.30, 0.54, 0.018, h - 0.018, 0.026, 8, color=COL_GUNMETAL, mat_kind="metal")
    b.add_beveled_ring(0.44, 0.555, 0.06, h - 0.06, 0.014, 8, color=COL_SILVER, mat_kind="metal")
    for k in range(8):
        a = (2.0 * math.pi * k) / 8.0 + math.pi / 8.0
        b.add_box((0.05, 0.10, h * 0.46),
                  loc=(math.cos(a) * 0.525, math.sin(a) * 0.525, h * 0.5),
                  rot=(0, 0, a), color=COL_VIOLET, mat_kind="accent", bevel=0.010)
    return b.finalize_and_export(os.path.join(MODELS_DIR, "mid_heavy_guard.glb"), mat_metal, mat_accent)


# ==============================================================================
# 下段パーツ（Bottom / ビット＆エクストリームギヤ）全8種
# ==============================================================================

def build_bottom_upper_neck(b: PartBuilder, neck_col=COL_GUNMETAL, collar_col=COL_SILVER):
    """全下段共通の中段接続ロックネック＆防振フランジ"""
    b.add_cylinder(0.115, 0.105, 0.06, 20, loc=(0, 0, 0.215), color=COL_OBSIDIAN, mat_kind="metal")
    b.add_beveled_ring(0.10, 0.27, 0.165, 0.212, 0.013, 28, color=collar_col, mat_kind="metal")
    b.add_beveled_ring(0.23, 0.33, 0.176, 0.208, 0.009, 28, color=neck_col, mat_kind="metal")


def build_bottom_flat_mode(mat_metal, mat_accent):
    """1. WIDE FLAT【N・量産型】: シンプルな太軸フラット＋標準10歯ギヤ"""
    b = PartBuilder("bottom_flat_mode")
    build_bottom_upper_neck(b, neck_col=COL_GUNMETAL, collar_col=COL_STEEL_MID)
    prof = [
        (0.0, 0.0), (0.135, 0.0), (0.142, 0.020), (0.142, 0.060),
        (0.120, 0.082), (0.155, 0.102), (0.155, 0.158), (0.135, 0.175),
    ]
    b.add_lathe(prof, 28, color=COL_SILVER, mat_kind="metal", cap_bottom=False)
    b.add_gear_teeth(10, 0.150, 0.192, 0.102, 0.154, tooth_arc_ratio=0.45, color=COL_STEEL_MID, mat_kind="metal")
    b.add_beveled_ring(0.138, 0.158, 0.022, 0.052, 0.006, 28, color=COL_SLATE_BLUE, mat_kind="accent")
    return b.finalize_and_export(os.path.join(MODELS_DIR, "bottom_flat_mode.glb"), mat_metal, mat_accent)


def build_bottom_sharp_bearing(mat_metal, mat_accent):
    """2. METAL NEEDLE【N・量産型】: シンプルな細メタルニードル軸＋標準10歯ギヤ"""
    b = PartBuilder("bottom_sharp_bearing")
    build_bottom_upper_neck(b, neck_col=COL_GUNMETAL, collar_col=COL_SILVER)
    prof = [
        (0.0, 0.0), (0.024, 0.006), (0.072, 0.062),
        (0.115, 0.095), (0.148, 0.110), (0.148, 0.165), (0.130, 0.178),
    ]
    b.add_lathe(prof, 28, color=COL_SILVER, mat_kind="metal", cap_bottom=False)
    b.add_gear_teeth(10, 0.142, 0.180, 0.112, 0.160, tooth_arc_ratio=0.44, color=COL_STEEL_MID, mat_kind="metal")
    b.add_beveled_ring(0.125, 0.175, 0.085, 0.108, 0.008, 24, color=COL_SAGE_TEAL, mat_kind="accent")
    return b.finalize_and_export(os.path.join(MODELS_DIR, "bottom_sharp_bearing.glb"), mat_metal, mat_accent)


def build_bottom_wide_anchor(mat_metal, mat_accent):
    """3. RUBBER DEF【R・カスタム】: 幅広ラバー接地リング＋6リブスタビライザー"""
    b = PartBuilder("bottom_wide_anchor")
    build_bottom_upper_neck(b, neck_col=COL_GUNMETAL, collar_col=COL_GUNMETAL)
    prof = [
        (0.0, 0.0), (0.170, 0.0), (0.182, 0.022), (0.182, 0.056),
        (0.145, 0.085), (0.168, 0.105), (0.168, 0.162), (0.140, 0.178),
    ]
    b.add_lathe(prof, 32, color=COL_RUBBER_DARK, mat_kind="metal", cap_bottom=False)
    b.add_gear_teeth(14, 0.162, 0.205, 0.105, 0.158, tooth_arc_ratio=0.46, color=COL_SILVER, mat_kind="metal")
    for k in range(6):
        a = (2.0 * math.pi * k) / 6.0
        b.add_box((0.065, 0.036, 0.058),
                  loc=(math.cos(a) * 0.215, math.sin(a) * 0.215, 0.120),
                  rot=(0, 0.22, a), color=COL_GUNMETAL, mat_kind="metal", bevel=0.006)
    b.add_beveled_ring(0.176, 0.202, 0.020, 0.050, 0.007, 32, color=COL_FLARE_ORANGE, mat_kind="accent")
    return b.finalize_and_export(os.path.join(MODELS_DIR, "bottom_wide_anchor.glb"), mat_metal, mat_accent)


def build_bottom_rush_gear(mat_metal, mat_accent):
    """4. RUBBER FLAT【R・カスタム】: 10歯ディープエクストリームギヤ＋細ラバーフラット"""
    b = PartBuilder("bottom_rush_gear")
    build_bottom_upper_neck(b, neck_col=COL_OBSIDIAN, collar_col=COL_GUNMETAL)
    prof = [
        (0.0, 0.0), (0.110, 0.0), (0.120, 0.018), (0.120, 0.062),
        (0.148, 0.088), (0.148, 0.162), (0.130, 0.178),
    ]
    b.add_lathe(prof, 32, color=COL_CHROME, mat_kind="metal", cap_bottom=False)
    b.add_gear_teeth(10, 0.142, 0.214, 0.088, 0.158, tooth_arc_ratio=0.46, color=COL_CRIMSON, mat_kind="accent")
    b.add_beveled_ring(0.114, 0.138, 0.016, 0.054, 0.006, 28, color=COL_RUBBER_DARK, mat_kind="metal")
    return b.finalize_and_export(os.path.join(MODELS_DIR, "bottom_rush_gear.glb"), mat_metal, mat_accent)


def build_bottom_ball_eternal(mat_metal, mat_accent):
    """5. POM BALL【R・カスタム】: 摺動POM球面ドーム軸＋軽量4支柱シュラウド"""
    b = PartBuilder("bottom_ball_eternal")
    build_bottom_upper_neck(b, neck_col=COL_GUNMETAL, collar_col=COL_SILVER)
    b.add_sphere(0.084, 24, 16, loc=(0, 0, 0.080), scale=(1.0, 1.0, 0.96), color=COL_POM_CREAM, mat_kind="accent")
    prof = [
        (0.076, 0.084), (0.104, 0.114), (0.140, 0.124), (0.140, 0.168), (0.125, 0.180),
    ]
    b.add_lathe(prof, 32, color=COL_GUNMETAL, mat_kind="metal", cap_bottom=False)
    b.add_gear_teeth(12, 0.134, 0.174, 0.122, 0.164, tooth_arc_ratio=0.40, color=COL_SILVER, mat_kind="metal")
    b.add_beveled_ring(0.184, 0.222, 0.092, 0.114, 0.007, 32, color=COL_AMBER, mat_kind="accent")
    for k in range(4):
        a = (2.0 * math.pi * k) / 4.0
        b.add_box((0.026, 0.030, 0.088),
                  loc=(math.cos(a) * 0.215, math.sin(a) * 0.215, 0.145),
                  rot=(0, -0.30, a), color=COL_SILVER, mat_kind="metal", bevel=0.005)
    return b.finalize_and_export(os.path.join(MODELS_DIR, "bottom_ball_eternal.glb"), mat_metal, mat_accent)


# ==============================================================================
# 精密競技機（SR）・フラッグシップ（SSR）11パーツ（派手さではなく精巧さで格の違いを表現）
# ==============================================================================

def build_top_leviathan(mat_metal, mat_accent):
    """7. LEVIATHAN【SR・精密CNC】: 3枚渦流スパイラル刃（ブラッシュドシルバー×ディープブルー×チタンリブ）"""
    b = PartBuilder("top_leviathan")
    build_top_base_chassis(b, z_mid=0.15, primary_col=COL_GUNMETAL, accent_col=COL_DEEP_BLUE)

    for k in range(3):
        base_a = (2.0 * math.pi * k) / 3.0
        secs = []
        steps = 14
        for s in range(steps + 1):
            t = s / steps
            ang = t * math.radians(108.0)
            r_out = 0.50 + 0.27 * (math.sin(t * math.pi * 0.85) ** 0.7)
            slope = 0.055 * (1.0 - t * 0.5)
            secs.append({
                "ang": ang, "r_in": 0.42, "r_out": r_out,
                "z_bot": 0.03, "z_top": 0.235 + 0.05 * math.sin(t * math.pi),
                "slope_z": slope, "chamfer": 0.025,
            })
        b.add_lofted_blade(secs, color=COL_CHROME, mat_kind="metal", angle_offset=base_a)

        a_secs = []
        for s in range(9):
            t = s / 8.0
            ang = math.radians(10.0) + t * math.radians(78.0)
            a_secs.append({
                "ang": ang, "r_in": 0.25, "r_out": 0.45 + 0.20 * math.sin(t * math.pi * 0.9),
                "z_bot": 0.20, "z_top": 0.278, "slope_z": 0.018, "chamfer": 0.014,
            })
        b.add_lofted_blade(a_secs, color=COL_DEEP_BLUE, mat_kind="accent", angle_offset=base_a)

        # CNC切削構造リブ（2段スリット造形）
        for off_deg, r_rib in ((38.0, 0.47), (64.0, 0.52)):
            fa = base_a + math.radians(off_deg)
            b.add_box((0.22, 0.030, 0.036),
                      loc=(math.cos(fa) * r_rib, math.sin(fa) * r_rib, 0.278),
                      rot=(0.08, -0.06, fa + 0.42), color=COL_GUNMETAL, mat_kind="metal", bevel=0.006)

    b.add_rivet_ring(6, 0.37, 0.270, pin_r=0.020, pin_h=0.028, angle_offset=math.radians(30.0), color=COL_CHROME)
    b.add_launcher_hooks(radius=0.295, z=0.262, accent_col=COL_CYAN)
    b.add_gear_chip_base(0.295, bezel_col=COL_CHROME, core_bg_col=COL_OBSIDIAN,
                         emblem_col=COL_CYAN, ring_accent_col=COL_DEEP_BLUE, detailed=True)
    for k in range(3):
        a = (2.0 * math.pi * k) / 3.0
        b.add_box((0.11, 0.024, 0.018), loc=(math.cos(a) * 0.085, math.sin(a) * 0.085, 0.304),
                  rot=(0, 0, a + 0.62), color=COL_CHROME, mat_kind="metal", bevel=0.004)
    return b.finalize_and_export(os.path.join(MODELS_DIR, "top_leviathan.glb"), mat_metal, mat_accent)


def build_top_garuda(mat_metal, mat_accent):
    """8. GARUDA【SR・精密CNC】: 8枚連装エアロタービン翼（サテンシルバー×ダークチタン×ディープエメラルド）"""
    b = PartBuilder("top_garuda")
    build_top_base_chassis(b, z_mid=0.155, primary_col=COL_GUNMETAL, accent_col=COL_TEAL)
    b.add_beveled_ring(0.50, 0.67, 0.032, 0.215, 0.028, 48, color=COL_SILVER, mat_kind="metal")

    for k in range(8):
        base_a = (2.0 * math.pi * k) / 8.0
        secs = []
        for s in range(7):
            t = s / 6.0
            ang = t * math.radians(38.0)
            peak = math.sin(t * math.pi)
            secs.append({
                "ang": ang, "r_in": 0.44, "r_out": 0.635 + 0.09 * (peak ** 0.8),
                "z_bot": 0.072, "z_top": 0.252 + 0.028 * peak,
                "slope_z": 0.015, "chamfer": 0.018,
            })
        b.add_lofted_blade(secs, color=COL_CHROME if k % 2 == 0 else COL_GUNMETAL, mat_kind="metal", angle_offset=base_a)
        fa = base_a + math.radians(19.0)
        b.add_box((0.21, 0.032, 0.030),
                  loc=(math.cos(fa) * 0.48, math.sin(fa) * 0.48, 0.270),
                  rot=(0, -0.04, fa + 0.34), color=COL_EMERALD if k % 2 == 0 else COL_SILVER,
                  mat_kind="accent" if k % 2 == 0 else "metal", bevel=0.006)

    b.add_rivet_ring(8, 0.37, 0.272, pin_r=0.018, pin_h=0.026, color=COL_CHROME)
    b.add_launcher_hooks(radius=0.295, z=0.264, accent_col=COL_EMERALD)
    b.add_gear_chip_base(0.296, bezel_col=COL_CHROME, core_bg_col=COL_OBSIDIAN,
                         emblem_col=COL_EMERALD, ring_accent_col=COL_TEAL, detailed=True)
    for k in range(4):
        a = (2.0 * math.pi * k) / 4.0 + math.radians(45.0)
        b.add_box((0.12, 0.020, 0.018), loc=(math.cos(a) * 0.078, math.sin(a) * 0.078, 0.306),
                  rot=(0, 0, a), color=COL_SILVER, mat_kind="metal", bevel=0.004)
    return b.finalize_and_export(os.path.join(MODELS_DIR, "top_garuda.glb"), mat_metal, mat_accent)


def build_top_behemoth(mat_metal, mat_accent):
    """9. BEHEMOTH【SR・精密CNC】: 4枚重装甲鍛造ハンマー（黒鋼×サテンブロンズ×バーントアンバー）"""
    b = PartBuilder("top_behemoth")
    build_top_base_chassis(b, z_mid=0.162, primary_col=COL_OBSIDIAN, accent_col=COL_DARK_RED)
    b.add_beveled_ring(0.40, 0.58, 0.035, 0.248, 0.024, 36, color=COL_GUNMETAL, mat_kind="metal")

    for k in range(4):
        base_a = (2.0 * math.pi * k) / 4.0
        secs = []
        for s in range(9):
            t = s / 8.0
            ang = t * math.radians(74.0)
            peak = math.sin(t * math.pi)
            secs.append({
                "ang": ang, "r_in": 0.42, "r_out": 0.58 + 0.17 * (peak ** 0.65),
                "z_bot": 0.025, "z_top": 0.258 + 0.05 * peak,
                "slope_z": -0.044 * peak, "chamfer": 0.026,
            })
        b.add_lofted_blade(secs, color=COL_BRONZE, mat_kind="metal", angle_offset=base_a)
        ma = base_a + math.radians(37.0)
        b.add_box((0.24, 0.085, 0.052),
                  loc=(math.cos(ma) * 0.49, math.sin(ma) * 0.49, 0.276),
                  rot=(0, 0.06, ma), color=COL_GUNMETAL, mat_kind="metal", bevel=0.010)
        b.add_box((0.18, 0.034, 0.024),
                  loc=(math.cos(ma) * 0.50, math.sin(ma) * 0.50, 0.302),
                  rot=(0, 0.06, ma), color=COL_FLARE_ORANGE, mat_kind="accent", bevel=0.005)

    b.add_rivet_ring(4, 0.37, 0.282, pin_r=0.024, pin_h=0.032, angle_offset=math.radians(37.0), color=COL_BRONZE)
    b.add_launcher_hooks(radius=0.295, z=0.270, accent_col=COL_FLARE_ORANGE)
    b.add_gear_chip_base(0.304, bezel_col=COL_BRONZE, core_bg_col=COL_OBSIDIAN,
                         emblem_col=COL_FLARE_ORANGE, ring_accent_col=COL_DARK_RED, detailed=True)
    for side in (-1, 1):
        b.add_box((0.11, 0.032, 0.020), loc=(side * 0.060, 0.0, 0.314),
                  rot=(0, 0, side * 0.4), color=COL_BRONZE, mat_kind="metal", bevel=0.004)
    return b.finalize_and_export(os.path.join(MODELS_DIR, "top_behemoth.glb"), mat_metal, mat_accent)


def build_top_chronos(mat_metal, mat_accent):
    """10. CHRONOS-X【SSR・フラッグシップ】: 高級機械式時計構造・6枚非対称精密ギア（漆黒チタン×切削銀×シャンパンゴールド）"""
    b = PartBuilder("top_chronos")
    build_top_base_chassis(b, z_mid=0.16, primary_col=COL_OBSIDIAN, accent_col=COL_CYAN)
    # 2重同心フライホイール＆精密内歯車
    b.add_beveled_ring(0.46, 0.62, 0.035, 0.215, 0.024, 48, color=COL_GUNMETAL, mat_kind="metal")
    b.add_beveled_ring(0.55, 0.695, 0.135, 0.255, 0.022, 48, color=COL_OBSIDIAN, mat_kind="metal")
    b.add_beveled_ring(0.51, 0.56, 0.225, 0.262, 0.010, 48, color=COL_GOLD, mat_kind="metal")

    for k in range(6):
        base_a = (2.0 * math.pi * k) / 6.0
        is_long = (k % 2 == 0)
        secs = []
        for s in range(9):
            t = s / 8.0
            ang = t * math.radians(52.0 if is_long else 44.0)
            peak = math.sin(t * math.pi)
            r_extra = 0.16 if is_long else 0.10
            secs.append({
                "ang": ang, "r_in": 0.44, "r_out": 0.61 + r_extra * (peak ** 0.72),
                "z_bot": 0.035, "z_top": 0.25 + 0.042 * peak,
                "slope_z": (0.042 if is_long else -0.032) * peak, "chamfer": 0.022,
            })
        b.add_lofted_blade(secs, color=COL_CHROME if is_long else COL_SILVER, mat_kind="metal", angle_offset=base_a)

        ga = base_a + math.radians(24.0)
        b.add_box((0.26, 0.034, 0.038),
                  loc=(math.cos(ga) * 0.49, math.sin(ga) * 0.49, 0.282),
                  rot=(0.05, -0.05, ga + 0.24),
                  color=COL_GOLD if is_long else COL_GUNMETAL, mat_kind="metal", bevel=0.007)
        if is_long:
            b.add_box((0.18, 0.018, 0.018),
                      loc=(math.cos(ga) * 0.51, math.sin(ga) * 0.51, 0.302),
                      rot=(0.05, -0.05, ga + 0.24), color=COL_CYAN, mat_kind="accent", bevel=0.004)

    # 24歯マイクロ時計ムーブメントリング
    b.add_gear_teeth(24, 0.335, 0.382, 0.256, 0.286, tooth_arc_ratio=0.42, color=COL_GOLD, mat_kind="metal")
    b.add_rivet_ring(6, 0.43, 0.278, pin_r=0.020, pin_h=0.030, color=COL_CHROME)
    b.add_launcher_hooks(radius=0.295, z=0.268, accent_col=COL_CYAN)
    b.add_gear_chip_base(0.306, bezel_col=COL_GOLD, core_bg_col=COL_OBSIDIAN,
                         emblem_col=COL_CYAN, ring_accent_col=COL_CYAN, detailed=True)
    b.add_box((0.14, 0.020, 0.020), loc=(0.036, 0.036, 0.316), rot=(0, 0, math.radians(45)),
              color=COL_CHROME, mat_kind="metal", bevel=0.004)
    b.add_box((0.10, 0.024, 0.020), loc=(-0.032, 0.018, 0.316), rot=(0, 0, math.radians(150)),
              color=COL_GOLD, mat_kind="metal", bevel=0.004)
    return b.finalize_and_export(os.path.join(MODELS_DIR, "top_chronos.glb"), mat_metal, mat_accent)


def build_top_bahamut(mat_metal, mat_accent):
    """11. BAHAMUT-Z【SSR・フラッグシップ】: 3枚多層鍛造ダブルアッパー刃（漆黒×切削プラチナ銀×暗紅×控えめシャンパンゴールド）"""
    b = PartBuilder("top_bahamut")
    build_top_base_chassis(b, z_mid=0.16, primary_col=COL_OBSIDIAN, accent_col=COL_DARK_RED)

    for k in range(3):
        base_a = (2.0 * math.pi * k) / 3.0
        secs = []
        steps = 15
        for s in range(steps + 1):
            t = s / steps
            ang = t * math.radians(106.0)
            if t < 0.62:
                u = t / 0.62
                r_out = 0.52 + 0.27 * (u ** 0.78)
                slope = 0.05 + 0.06 * u
            else:
                u = (t - 0.62) / 0.38
                r_out = 0.79 - 0.245 * (u ** 1.25)
                slope = 0.07 * (1.0 - u)
            secs.append({
                "ang": ang, "r_in": 0.42, "r_out": r_out,
                "z_bot": 0.028, "z_top": 0.245 + 0.07 * math.sin(t * math.pi * 0.9),
                "slope_z": slope, "chamfer": 0.026,
            })
        b.add_lofted_blade(secs, color=COL_CHROME, mat_kind="metal", angle_offset=base_a)

        # 上層二段スリット構造アーマー（ダークチタン＋暗紅インレイ）
        a_secs = []
        for s in range(10):
            t = s / 9.0
            ang = math.radians(10.0) + t * math.radians(82.0)
            a_secs.append({
                "ang": ang, "r_in": 0.25, "r_out": 0.47 + 0.22 * math.sin(t * math.pi * 0.85),
                "z_bot": 0.20, "z_top": 0.292 + 0.02 * math.sin(t * math.pi),
                "slope_z": 0.024, "chamfer": 0.016,
            })
        b.add_lofted_blade(a_secs, color=COL_GUNMETAL, mat_kind="metal", angle_offset=base_a)

        # 精密シャンパンゴールドの面取りエッジ＆深紅スリット
        ga = base_a + math.radians(60.0)
        b.add_box((0.24, 0.042, 0.054),
                  loc=(math.cos(ga) * 0.57, math.sin(ga) * 0.57, 0.258),
                  rot=(0.12, -0.12, ga + 0.32), color=COL_GOLD, mat_kind="metal", bevel=0.010)
        va = base_a + math.radians(34.0)
        b.add_box((0.23, 0.032, 0.030),
                  loc=(math.cos(va) * 0.45, math.sin(va) * 0.45, 0.298),
                  rot=(0, -0.05, va + 0.36), color=COL_CRIMSON, mat_kind="accent", bevel=0.006)

    b.add_gear_teeth(18, 0.335, 0.375, 0.258, 0.288, tooth_arc_ratio=0.40, color=COL_GOLD, mat_kind="metal")
    b.add_rivet_ring(6, 0.42, 0.282, pin_r=0.020, pin_h=0.030, color=COL_GOLD)
    b.add_launcher_hooks(radius=0.295, z=0.272, accent_col=COL_CRIMSON)
    b.add_gear_chip_base(0.312, bezel_col=COL_GOLD, core_bg_col=COL_OBSIDIAN,
                         emblem_col=COL_CRIMSON, ring_accent_col=COL_DARK_RED, detailed=True)
    for k in range(3):
        a = (2.0 * math.pi * k) / 3.0 + math.radians(30.0)
        b.add_box((0.13, 0.026, 0.020), loc=(math.cos(a) * 0.088, math.sin(a) * 0.088, 0.322),
                  rot=(0, 0, a + 0.35), color=COL_GOLD, mat_kind="metal", bevel=0.004)
    return b.finalize_and_export(os.path.join(MODELS_DIR, "top_bahamut.glb"), mat_metal, mat_accent)


def build_mid_turbo_65(mat_metal, mat_accent):
    """6. 低 65・爆速【SR・精密CNC】(h=0.16): 6枚精密タービンフィン＋ディープシアンスリット"""
    h = 0.16
    b = PartBuilder("mid_turbo_65")
    build_mid_core_hub(b, h, hub_col=COL_GUNMETAL, lock_col=COL_CHROME)
    b.add_beveled_ring(0.28, 0.46, 0.015, h - 0.015, 0.015, 36, color=COL_SILVER, mat_kind="metal")
    for k in range(6):
        a = (2.0 * math.pi * k) / 6.0
        t_secs = []
        for s in range(7):
            t = s / 6.0
            ang = t * math.radians(42.0)
            peak = math.sin(t * math.pi)
            t_secs.append({
                "ang": ang, "r_in": 0.38, "r_out": 0.465 + 0.095 * peak,
                "z_bot": 0.022, "z_top": h - 0.022, "slope_z": 0.016, "chamfer": 0.014,
            })
        b.add_lofted_blade(t_secs, color=COL_CHROME, mat_kind="metal", angle_offset=a)
        ra = a + math.radians(21.0)
        b.add_box((0.13, 0.026, 0.022), loc=(math.cos(ra) * 0.44, math.sin(ra) * 0.44, h - 0.016),
                  rot=(0, 0, ra + 0.3), color=COL_CYAN, mat_kind="accent", bevel=0.005)
    return b.finalize_and_export(os.path.join(MODELS_DIR, "mid_turbo_65.glb"), mat_metal, mat_accent)


def build_mid_aegis_80(mat_metal, mat_accent):
    """7. 高 80・聖盾【SR・精密CNC】(h=0.24): 6角多層チタン＆サテンブロンズ重装甲＋ディープエメラルド"""
    h = 0.24
    b = PartBuilder("mid_aegis_80")
    build_mid_core_hub(b, h, hub_col=COL_GUNMETAL, lock_col=COL_BRONZE)
    b.add_beveled_ring(0.30, 0.54, 0.02, h - 0.02, 0.026, 6, color=COL_SILVER, mat_kind="metal")
    b.add_beveled_ring(0.36, 0.515, 0.06, h - 0.06, 0.018, 12, color=COL_OBSIDIAN, mat_kind="metal")
    b.add_beveled_ring(0.46, 0.55, 0.085, h - 0.085, 0.014, 6, color=COL_BRONZE, mat_kind="metal")
    for k in range(6):
        a = (2.0 * math.pi * k) / 6.0
        b.add_box((0.065, 0.15, h * 0.52),
                  loc=(math.cos(a) * 0.525, math.sin(a) * 0.525, h * 0.5),
                  rot=(0, 0, a), color=COL_EMERALD, mat_kind="accent", bevel=0.012)
    return b.finalize_and_export(os.path.join(MODELS_DIR, "mid_aegis_80.glb"), mat_metal, mat_accent)


def build_mid_omega_72(mat_metal, mat_accent):
    """8. 極 72・オメガ【SSR・フラッグシップ】(h=0.20): 3層精密積層リング（漆黒×切削銀×シャンパンゴールド×暗紫スリット）"""
    h = 0.20
    b = PartBuilder("mid_omega_72")
    build_mid_core_hub(b, h, hub_col=COL_OBSIDIAN, lock_col=COL_GOLD)
    b.add_beveled_ring(0.28, 0.51, 0.015, 0.072, 0.015, 36, color=COL_GUNMETAL, mat_kind="metal")
    b.add_beveled_ring(0.30, 0.54, 0.070, 0.128, 0.014, 36, color=COL_VIOLET, mat_kind="accent")
    b.add_beveled_ring(0.28, 0.51, 0.126, h - 0.015, 0.015, 36, color=COL_CHROME, mat_kind="metal")
    b.add_gear_teeth(12, 0.495, 0.568, 0.036, h - 0.036, tooth_arc_ratio=0.40, color=COL_GOLD, mat_kind="metal")
    return b.finalize_and_export(os.path.join(MODELS_DIR, "mid_omega_72.glb"), mat_metal, mat_accent)


def build_bottom_spike_metal(mat_metal, mat_accent):
    """6. METAL SPIKE【SR・精密CNC】: 超細切削スパイク＋14歯クロームギヤ＋ディープブルーカラー"""
    b = PartBuilder("bottom_spike_metal")
    build_bottom_upper_neck(b, neck_col=COL_GUNMETAL, collar_col=COL_CHROME)
    prof = [
        (0.0, 0.0), (0.016, 0.004), (0.055, 0.068),
        (0.110, 0.105), (0.148, 0.118), (0.148, 0.168), (0.125, 0.180),
    ]
    b.add_lathe(prof, 32, color=COL_CHROME, mat_kind="metal", cap_bottom=False)
    b.add_gear_teeth(14, 0.142, 0.184, 0.116, 0.164, tooth_arc_ratio=0.42, color=COL_SILVER, mat_kind="metal")
    b.add_beveled_ring(0.145, 0.208, 0.096, 0.120, 0.009, 28, color=COL_DEEP_BLUE, mat_kind="accent")
    return b.finalize_and_export(os.path.join(MODELS_DIR, "bottom_spike_metal.glb"), mat_metal, mat_accent)


def build_bottom_xtreme_rubber(mat_metal, mat_accent):
    """7. X-RUBBER【SR・精密CNC】: 極太マットラバー＋14歯サテンブロンズギヤ＋深紅グリップ帯"""
    b = PartBuilder("bottom_xtreme_rubber")
    build_bottom_upper_neck(b, neck_col=COL_OBSIDIAN, collar_col=COL_BRONZE)
    prof = [
        (0.0, 0.0), (0.162, 0.0), (0.175, 0.022), (0.175, 0.064),
        (0.154, 0.092), (0.164, 0.162), (0.135, 0.178),
    ]
    b.add_lathe(prof, 32, color=COL_RUBBER_DARK, mat_kind="metal", cap_bottom=False)
    b.add_beveled_ring(0.166, 0.190, 0.016, 0.060, 0.007, 32, color=COL_CRIMSON, mat_kind="accent")
    b.add_gear_teeth(14, 0.156, 0.218, 0.092, 0.158, tooth_arc_ratio=0.45, color=COL_BRONZE, mat_kind="metal")
    return b.finalize_and_export(os.path.join(MODELS_DIR, "bottom_xtreme_rubber.glb"), mat_metal, mat_accent)


def build_bottom_bearing_gold(mat_metal, mat_accent):
    """8. GOLD BEARING【SSR・フラッグシップ】: 精密ベアリングレース（12粒鋼球露出）＋シャンパンゴールド軸"""
    b = PartBuilder("bottom_bearing_gold")
    build_bottom_upper_neck(b, neck_col=COL_OBSIDIAN, collar_col=COL_GOLD)
    b.add_sphere(0.070, 24, 16, loc=(0, 0, 0.066), scale=(1.0, 1.0, 0.96), color=COL_GOLD, mat_kind="metal")
    prof = [
        (0.064, 0.070), (0.100, 0.106), (0.144, 0.120), (0.144, 0.168), (0.125, 0.180),
    ]
    b.add_lathe(prof, 32, color=COL_CHROME, mat_kind="metal", cap_bottom=False)
    b.add_gear_teeth(12, 0.138, 0.182, 0.120, 0.164, tooth_arc_ratio=0.40, color=COL_GOLD, mat_kind="metal")
    b.add_beveled_ring(0.182, 0.236, 0.086, 0.112, 0.009, 32, color=COL_GUNMETAL, mat_kind="metal")
    b.add_beveled_ring(0.186, 0.240, 0.095, 0.106, 0.004, 32, color=COL_VIOLET, mat_kind="accent")
    for k in range(12):
        a = (2.0 * math.pi * k) / 12.0
        b.add_sphere(0.019, 10, 8, loc=(math.cos(a) * 0.160, math.sin(a) * 0.160, 0.088),
                     color=COL_CHROME, mat_kind="metal")
    return b.finalize_and_export(os.path.join(MODELS_DIR, "bottom_bearing_gold.glb"), mat_metal, mat_accent)


# ==============================================================================
# スタジオ照明 透過PNGサムネイル自動レンダリング（256x256）
# ==============================================================================

def setup_studio_world():
    scene = bpy.context.scene
    if scene.world is None:
        scene.world = bpy.data.worlds.new("StudioWorld")
    world = scene.world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputWorld")
    bg = nt.nodes.new("ShaderNodeBackground")
    # 金属のエッジと質感を引き出すニュートラルクールなスタジオ環境光
    bg.inputs["Color"].default_value = (0.34, 0.39, 0.46, 1.0)
    bg.inputs["Strength"].default_value = 0.85
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])


def render_part_thumbnail(objs, thumb_path: str, category: str):
    """
    パーツ単体を透過背景・スタジオ3点照明で256x256 PNGへレンダリングする。
    """
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = 256
    scene.render.resolution_y = 256
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = True
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.image_settings.compression = 85
    if hasattr(scene.eevee, "taa_render_samples"):
        scene.eevee.taa_render_samples = 24
    try:
        scene.view_settings.view_transform = "AgX"
        scene.view_settings.look = "AgX - Medium High Contrast"
    except Exception:
        scene.view_settings.view_transform = "Standard"
    scene.view_settings.exposure = 0.25

    setup_studio_world()

    # オブジェクト群のワールド空間バウンディングボックスを算出
    min_v = Vector((1e9, 1e9, 1e9))
    max_v = Vector((-1e9, -1e9, -1e9))
    for obj in objs:
        for corner in obj.bound_box:
            wc = obj.matrix_world @ Vector(corner)
            min_v.x = min(min_v.x, wc.x)
            min_v.y = min(min_v.y, wc.y)
            min_v.z = min(min_v.z, wc.z)
            max_v.x = max(max_v.x, wc.x)
            max_v.y = max(max_v.y, wc.y)
            max_v.z = max(max_v.z, wc.z)

    center = (min_v + max_v) * 0.5
    size = max_v - min_v
    radius = max(0.22, max(size.x, size.y, size.z) * 0.5)

    # カテゴリ別に形状が一番わかりやすい角度・余白を設定（刃先が切れないよう余白確保）
    if category == "top":
        azim = math.radians(34.0)
        elev = math.radians(46.0)
        dist = radius * 3.48
    elif category == "mid":
        azim = math.radians(32.0)
        elev = math.radians(30.0)
        dist = radius * 3.38
    else:
        # BOT は軸先形状（フラット/ニードル/ボール/ラバー）とギヤ歯の両方が見える斜め角度
        azim = math.radians(34.0)
        elev = math.radians(-12.0)
        dist = radius * 3.45

    cam_pos = center + Vector((
        math.cos(elev) * math.cos(azim) * dist,
        math.cos(elev) * math.sin(azim) * dist,
        math.sin(elev) * dist,
    ))

    cam_data = bpy.data.cameras.new("ThumbCam")
    cam_data.lens = 52.0
    cam_obj = bpy.data.objects.new("ThumbCam", cam_data)
    bpy.context.collection.objects.link(cam_obj)
    cam_obj.location = cam_pos
    direction = center - cam_pos
    cam_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    scene.camera = cam_obj

    # スタジオ3点照明（キー・フィル・リム）
    lights = []
    under_energy = 115.0 if category == "bottom" else 52.0
    light_specs = [
        ("KeyLight", (2.2, -1.6, 3.0), 160.0, 1.8, (1.0, 0.97, 0.93)),
        ("FillLight", (-2.6, 1.4, 1.6), 82.0, 2.4, (0.84, 0.91, 1.0)),
        ("RimLight", (-1.4, -2.4, 2.2), 145.0, 1.6, (0.90, 0.96, 1.0)),
        ("UnderBounce", (1.2, 0.9, -1.8), under_energy, 2.4, (0.92, 0.95, 1.0)),
    ]
    for lname, lpos, energy, lsize, lcol in light_specs:
        ldata = bpy.data.lights.new(lname, type="AREA")
        ldata.energy = energy
        ldata.size = lsize
        ldata.color = lcol
        lobj = bpy.data.objects.new(lname, ldata)
        bpy.context.collection.objects.link(lobj)
        lobj.location = center + Vector(lpos)
        lobj.rotation_euler = (center - lobj.location).to_track_quat("-Z", "Y").to_euler()
        lights.append(lobj)

    os.makedirs(os.path.dirname(thumb_path), exist_ok=True)
    scene.render.filepath = thumb_path
    bpy.ops.render.render(write_still=True)

    # カメラ・ライト後片付け
    bpy.data.objects.remove(cam_obj, do_unlink=True)
    for lobj in lights:
        bpy.data.objects.remove(lobj, do_unlink=True)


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
    os.makedirs(THUMBS_DIR, exist_ok=True)

    # 1. 上段11種（GLB出力＋極座標JSON同期＋スタジオPNGサムネイル出力）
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
        thumb_path = os.path.join(THUMBS_DIR, f"{pid}.png")
        render_part_thumbnail(objs, thumb_path, "top")
        glb_size = os.path.getsize(os.path.join(MODELS_DIR, f"{pid}.glb"))
        thumb_size = os.path.getsize(thumb_path)
        summary.append(f"TOP [{rarity}] {pid}: {glb_size // 1024}KB glb / {thumb_size // 1024}KB png")

    # 2. 中段8種
    for pid, fn in MID_SPECS:
        clear_scene()
        mat_metal, mat_accent = create_aaa_materials()
        objs = fn(mat_metal, mat_accent)
        thumb_path = os.path.join(THUMBS_DIR, f"{pid}.png")
        render_part_thumbnail(objs, thumb_path, "mid")
        glb_size = os.path.getsize(os.path.join(MODELS_DIR, f"{pid}.glb"))
        thumb_size = os.path.getsize(thumb_path)
        summary.append(f"MID {pid}: {glb_size // 1024}KB glb / {thumb_size // 1024}KB png")

    # 3. 下段8種
    for pid, fn in BOTTOM_SPECS:
        clear_scene()
        mat_metal, mat_accent = create_aaa_materials()
        objs = fn(mat_metal, mat_accent)
        thumb_path = os.path.join(THUMBS_DIR, f"{pid}.png")
        render_part_thumbnail(objs, thumb_path, "bottom")
        glb_size = os.path.getsize(os.path.join(MODELS_DIR, f"{pid}.glb"))
        thumb_size = os.path.getsize(thumb_path)
        summary.append(f"BOT {pid}: {glb_size // 1024}KB glb / {thumb_size // 1024}KB png")

    print("=== CRAFTED 27 PARTS + THUMBS COMPLETE ===")
    for line in summary:
        print(line)


if __name__ == "__main__":
    run_all()
