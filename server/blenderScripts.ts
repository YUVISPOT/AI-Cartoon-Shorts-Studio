/**
 * Generates standalone Python 3 scripts for the user's laptop:
 * 1. blender_scene_builder.py — Runs inside Blender 3.3+ / 4.x (Cycles GPU/CPU or EEVEE) to reconstruct
 *    terrain, biome landmarks, props, articulated characters/animals, animated cameras, and cinematic lighting.
 * 2. blender_worker.py — Zero-dependency Python 3 bridge daemon that polls this Studio server,
 *    renders queued shots via local Blender, streams progress, and uploads frames back for MP4 muxing.
 */

export function getBlenderSceneBuilderScript(): string {
  return String.raw`#!/usr/bin/env python3
"""
AI Cartoon Shorts Studio - High-Quality Blender Scene Builder & Renderer
Compatible with Blender 3.3+ through 4.4+ (Cycles GPU/CPU + OpenImageDenoise & EEVEE).

Usage inside Blender GUI (Scripting workspace) or CLI:
  blender --python build_in_blender.py
  blender -b --factory-startup --python build_in_blender.py -- --manifest scene_manifest.json --out frames --render --engine CYCLES --samples 64
"""

import argparse
import json
import math
import os
import sys

import bpy
import bmesh
from mathutils import Euler, Matrix, Vector


def parse_args():
    argv = sys.argv
    if "--" in argv:
        argv = argv[argv.index("--") + 1 :]
    else:
        argv = []
    parser = argparse.ArgumentParser(description="Build & render Studio scene in Blender")
    parser.add_argument("--manifest", default="scene_manifest.json", help="Path to scene_manifest.json")
    parser.add_argument("--out", default="frames", help="Output directory for rendered frames")
    parser.add_argument("--save-blend", default="", help="Optional path to save generated .blend file")
    parser.add_argument("--render", action="store_true", help="Render animation frames to --out")
    parser.add_argument("--engine", default="", help="Override engine: CYCLES or EEVEE")
    parser.add_argument("--samples", type=int, default=0, help="Override render samples")
    parser.add_argument("--device", default="auto", choices=["auto", "gpu", "cpu"], help="Cycles compute device")
    parser.add_argument("--width", type=int, default=0, help="Override output width")
    parser.add_argument("--height", type=int, default=0, help="Override output height")
    parser.add_argument("--frame-start", type=int, default=-1, help="Start frame override")
    parser.add_argument("--frame-end", type=int, default=-1, help="End frame override")
    return parser.parse_args(argv)


def t2b(p):
    """Convert Three.js (x, y_up, z_toward_viewer) to Blender (x, y_away, z_up)."""
    return Vector((float(p[0]), -float(p[2]), float(p[1])))


def hex_to_rgba(color_str, alpha=1.0):
    if not isinstance(color_str, str):
        return (0.7, 0.7, 0.7, alpha)
    s = color_str.strip()
    if s.startswith("#"):
        s = s[1:]
        if len(s) == 3:
            s = "".join(c * 2 for c in s)
        if len(s) >= 6:
            r = int(s[0:2], 16) / 255.0
            g = int(s[2:4], 16) / 255.0
            b = int(s[4:6], 16) / 255.0
            # Convert sRGB hex roughly to linear for Cycles Principled BSDF
            def to_lin(c):
                return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
            return (to_lin(r), to_lin(g), to_lin(b), alpha)
    return (0.65, 0.65, 0.65, alpha)


def rgb_to_lin(rgb):
    def to_lin(c):
        c = max(0.0, float(c))
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
    return (to_lin(rgb[0]), to_lin(rgb[1]), to_lin(rgb[2]))


def set_bsdf_input(bsdf, candidate_names, val):
    for name in candidate_names:
        if name in bsdf.inputs:
            bsdf.inputs[name].default_value = val
            return True
    return False


def make_material(name, color="#cccccc", roughness=0.55, metallic=0.0, subsurface=0.0, emission=None, emission_strength=0.0):
    if name in bpy.data.materials:
        return bpy.data.materials[name]
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    bsdf = nodes.get("Principled BSDF")
    if bsdf:
        rgba = hex_to_rgba(color) if isinstance(color, str) else (*rgb_to_lin(color[:3]), 1.0)
        set_bsdf_input(bsdf, ["Base Color"], rgba)
        set_bsdf_input(bsdf, ["Roughness"], roughness)
        set_bsdf_input(bsdf, ["Metallic"], metallic)
        set_bsdf_input(bsdf, ["Specular IOR Level", "Specular"], 0.45)
        if subsurface > 0:
            set_bsdf_input(bsdf, ["Subsurface Weight", "Subsurface"], subsurface)
        if emission is not None and emission_strength > 0:
            er = hex_to_rgba(emission) if isinstance(emission, str) else (*rgb_to_lin(emission[:3]), 1.0)
            set_bsdf_input(bsdf, ["Emission Color", "Emission"], er)
            set_bsdf_input(bsdf, ["Emission Strength"], emission_strength)
    return mat


def get_or_create_collection(name, parent=None):
    col = bpy.data.collections.get(name)
    if not col:
        col = bpy.data.collections.new(name)
        (parent or bpy.context.scene.collection).children.link(col)
    return col


def link_to_collection(obj, col):
    for c in list(obj.users_collection):
        c.objects.unlink(obj)
    col.objects.link(obj)


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    try:
        bpy.data.orphans_purge(do_recursive=True)
    except Exception:
        pass


def add_primitive(kind, name, location=(0, 0, 0), scale=(1, 1, 1), rotation=(0, 0, 0), material=None, collection=None, parent=None, smooth=True):
    mesh = bpy.data.meshes.new(name + "_mesh")
    bm = bmesh.new()
    if kind == "cube":
        bmesh.ops.create_cube(bm, size=1.0)
    elif kind == "sphere":
        bmesh.ops.create_uvsphere(bm, u_segments=20, v_segments=14, radius=0.5)
    elif kind == "cylinder":
        bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=18, radius1=0.5, radius2=0.5, depth=1.0)
    elif kind == "cone":
        bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=18, radius1=0.5, radius2=0.02, depth=1.0)
    else:
        bmesh.ops.create_cube(bm, size=1.0)
    bm.to_mesh(mesh)
    bm.free()

    if smooth and kind in ("sphere", "cylinder", "cone"):
        for poly in mesh.polygons:
            poly.use_smooth = True

    obj = bpy.data.objects.new(name, mesh)
    obj.location = Vector(location)
    obj.scale = Vector(scale)
    obj.rotation_euler = Euler(rotation, "XYZ")
    if material is not None:
        obj.data.materials.append(material)
    link_to_collection(obj, collection or bpy.context.scene.collection)
    if parent is not None:
        obj.parent = parent
    return obj


def build_terrain(manifest, col):
    tg = manifest.get("terrainGrid")
    biome = manifest.get("biome", "town_square")
    art_tex = (manifest.get("artDirection") or {}).get("texture") or {}
    micro_relief = float(art_tex.get("microRelief", 1.1))

    if not tg or not tg.get("heights"):
        return

    nx = int(tg["nx"])
    nz = int(tg["nz"])
    x_min = float(tg["xMin"])
    x_max = float(tg["xMax"])
    z_min = float(tg["zMin"])
    z_max = float(tg["zMax"])
    heights = tg["heights"]

    mesh = bpy.data.meshes.new("TerrainMesh")
    bm = bmesh.new()
    verts = []
    for iz in range(nz):
        z = z_min + (z_max - z_min) * (iz / max(1, nz - 1))
        row = []
        for ix in range(nx):
            x = x_min + (x_max - x_min) * (ix / max(1, nx - 1))
            y = float(heights[iz * nx + ix])
            v = bm.verts.new((x, -z, y))
            row.append(v)
        verts.append(row)
    bm.verts.ensure_lookup_table()
    for iz in range(nz - 1):
        for ix in range(nx - 1):
            bm.faces.new((verts[iz][ix], verts[iz][ix + 1], verts[iz + 1][ix + 1], verts[iz + 1][ix]))
    bm.to_mesh(mesh)
    bm.free()
    for p in mesh.polygons:
        p.use_smooth = True

    obj = bpy.data.objects.new("StudioTerrain", mesh)
    link_to_collection(obj, col)

    palette = {
        "town_square": ("#8b7e6d", "#6e655a", 0.78),
        "mountain_village": ("#5c7742", "#6e5d4a", 0.85),
        "desert_dunes": ("#d5a96b", "#b68044", 0.90),
        "island_coast": ("#d4be8a", "#5d6c53", 0.86),
        "bridge_river": ("#587344", "#5c574f", 0.84),
        "castle_cliff": ("#6b6660", "#4b4744", 0.55),
        "lab_workshop": ("#555359", "#3d3b42", 0.58),
        "supermarket": ("#e2e8f0", "#cbd5e1", 0.42),
    }.get(biome, ("#64774a", "#6e6456", 0.82))

    mat = bpy.data.materials.new("TerrainMaterial")
    mat.use_nodes = True
    nt = mat.node_tree
    nodes = nt.nodes
    links = nt.links
    bsdf = nodes.get("Principled BSDF")
    tex_coord = nodes.new("ShaderNodeTexCoord")
    noise = nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 4.5
    noise.inputs["Detail"].default_value = 6.0
    noise.inputs["Roughness"].default_value = 0.65
    ramp = nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].color = hex_to_rgba(palette[0])
    ramp.color_ramp.elements[1].color = hex_to_rgba(palette[1])
    bump = nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = min(0.45, 0.16 * micro_relief)
    bump.inputs["Distance"].default_value = 0.25

    links.new(tex_coord.outputs["Object"], noise.inputs["Vector"])
    links.new(noise.outputs["Fac"], ramp.inputs["Fac"])
    links.new(ramp.outputs["Color"], bsdf.inputs["Base Color"])
    links.new(noise.outputs["Fac"], bump.inputs["Height"])
    links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    set_bsdf_input(bsdf, ["Roughness"], palette[2])
    obj.data.materials.append(mat)


def build_biome_landmarks(manifest, col):
    biome = manifest.get("biome", "town_square")
    stone_mat = make_material("BiomeStone", "#9a948a", roughness=0.72)
    dark_stone = make_material("BiomeDarkStone", "#5f5c57", roughness=0.80)
    wood_mat = make_material("BiomeWood", "#6f4a2d", roughness=0.74)
    roof_mat = make_material("BiomeRoof", "#a44a38", roughness=0.68)
    wall_mat = make_material("BiomePlaster", "#e2d5be", roughness=0.78)
    water_mat = make_material("BiomeWater", "#276b8c", roughness=0.08, metallic=0.05)
    sand_mat = make_material("BiomeSand", "#d9be8b", roughness=0.88)

    if biome in ("island_coast", "bridge_river"):
        water_y = -0.35 if biome == "island_coast" else 0.25
        water_z_center = -18.0 if biome == "island_coast" else 42.0
        add_primitive(
            "cube",
            "WaterPlane",
            location=(0, -water_z_center, water_y - 0.1),
            scale=(240, 240, 0.2),
            material=water_mat,
            collection=col,
            smooth=False,
        )

    if biome == "bridge_river":
        add_primitive("cube", "BridgeDeck", location=(0, -42, 1.55), scale=(5.4, 24.0, 0.35), material=wood_mat, collection=col, smooth=False)
        for sx in (-2.5, 2.5):
            add_primitive("cube", f"BridgeRail_{sx}", location=(sx, -42, 2.2), scale=(0.22, 24.0, 0.9), material=wood_mat, collection=col, smooth=False)

    elif biome == "town_square":
        add_primitive("cylinder", "FountainBasin", location=(0, -50, 0.45), scale=(5.2, 5.2, 0.8), material=stone_mat, collection=col)
        add_primitive("cylinder", "FountainWater", location=(0, -50, 0.72), scale=(4.5, 4.5, 0.22), material=water_mat, collection=col)
        add_primitive("cylinder", "FountainPillar", location=(0, -50, 1.45), scale=(1.1, 1.1, 1.7), material=stone_mat, collection=col)
        houses = [
            (-16, 38, 6.2, 5.2, 5.6, 0.15),
            (16, 38, 6.2, 5.2, 5.8, -0.15),
            (-18, 55, 6.4, 5.5, 6.2, 0.08),
            (18, 55, 6.4, 5.5, 5.4, -0.08),
            (-15, 70, 5.8, 5.0, 5.2, -0.12),
            (15, 70, 5.8, 5.0, 5.5, 0.12),
        ]
        for idx, (hx, hz, w, d, h, rot) in enumerate(houses):
            by = -hz
            add_primitive("cube", f"TownHouse_{idx}", location=(hx, by, h * 0.5), scale=(w, d, h), rotation=(0, 0, rot), material=wall_mat, collection=col, smooth=False)
            add_primitive("cone", f"TownRoof_{idx}", location=(hx, by, h + 1.25), scale=(w * 1.25, d * 1.25, 2.5), rotation=(0, 0, rot + math.pi * 0.25), material=roof_mat, collection=col, smooth=False)

    elif biome == "mountain_village":
        village_houses = [
            (-12, 54, 5.6, 4.4, 3.1, 1.4),
            (12, 58, 5.4, 4.3, 3.2, -1.4),
            (-13, 72, 6.0, 4.6, 3.3, 1.5),
            (13, 79, 5.8, 4.5, 3.1, -1.5),
            (-14, 94, 5.5, 4.2, 3.0, 1.4),
            (14, 99, 5.7, 4.4, 3.2, -1.4),
        ]
        for idx, (hx, hz, w, d, h, rot) in enumerate(village_houses):
            by = -hz
            add_primitive("cube", f"VillageHouse_{idx}", location=(hx, by, h * 0.5), scale=(w, d, h), rotation=(0, 0, rot), material=wall_mat, collection=col, smooth=False)
            add_primitive("cone", f"VillageRoof_{idx}", location=(hx, by, h + 0.9), scale=(w * 1.15, d * 1.15, 1.8), rotation=(0, 0, rot + math.pi * 0.25), material=roof_mat, collection=col, smooth=False)

    elif biome == "castle_cliff":
        add_primitive("cube", "HallFloor", location=(0, -50, 0.0), scale=(36, 48, 0.3), material=dark_stone, collection=col, smooth=False)
        for idx, (cx, cz) in enumerate([(-12, 36), (12, 36), (-12, 52), (12, 52), (-12, 68), (12, 68)]):
            add_primitive("cylinder", f"CastleTower_{idx}", location=(cx, -cz, 5.0), scale=(2.1, 2.1, 10.0), material=stone_mat, collection=col)
            add_primitive("cone", f"CastleSpire_{idx}", location=(cx, -cz, 11.2), scale=(2.5, 2.5, 2.4), material=roof_mat, collection=col)

    elif biome == "desert_dunes":
        for idx, (rx, rz, rs) in enumerate([(-18, 44, 4.2), (19, 62, 5.0), (-22, 82, 6.0)]):
            add_primitive("cone", f"DesertMesa_{idx}", location=(rx, -rz, rs * 0.5), scale=(rs * 1.8, rs * 1.5, rs), material=sand_mat, collection=col)

    elif biome == "lab_workshop":
        add_primitive("cube", "WorkshopFloor", location=(0, -50, 0.0), scale=(26, 26, 0.25), material=dark_stone, collection=col, smooth=False)
        add_primitive("cube", "WorkshopBackWall", location=(0, -34, 4.0), scale=(26, 0.6, 8.0), material=stone_mat, collection=col, smooth=False)

    elif biome == "supermarket":
        tile_mat = make_material("MarketTile", "#e2e8f0", roughness=0.42)
        market_wall = make_material("MarketWall", "#f8fafc", roughness=0.65)
        teal_trim = make_material("MarketTeal", "#0f766e", roughness=0.55)
        add_primitive("cube", "MarketFloor", location=(0, -4, 0.0), scale=(29, 34, 0.2), material=tile_mat, collection=col, smooth=False)
        add_primitive("cube", "MarketBackWall", location=(0, 12.5, 3.2), scale=(29, 0.7, 6.4), material=market_wall, collection=col, smooth=False)
        for ax in (-6.2, 6.2):
            add_primitive("cube", f"MarketAisle_{ax}", location=(ax, -3.0, 1.1), scale=(1.2, 11.0, 2.2), material=teal_trim, collection=col, smooth=False)


def build_scene_objects(manifest, col):
    placed_keys = set()
    wood_mat = make_material("PropWood", "#6b4728", roughness=0.72)
    iron_mat = make_material("PropIron", "#30343b", roughness=0.38, metallic=0.82)
    brass_mat = make_material("PropBrass", "#c49b3e", roughness=0.30, metallic=0.88)
    stone_mat = make_material("PropStone", "#847f77", roughness=0.80)
    cloth_mat = make_material("PropSail", "#ede4cf", roughness=0.85)
    leaf_mat = make_material("PropLeaves", "#3f6d34", roughness=0.78)
    paper_mat = make_material("PropPaper", "#f3ead4", roughness=0.85)
    glow_mat = make_material("PropLanternGlow", "#ffd88a", roughness=0.2, emission="#ffad42", emission_strength=6.0)

    for shot in manifest.get("shots", []):
        for obj_spec in (shot.get("sceneObjects") or []):
            kind = str(obj_spec.get("kind", "crate"))
            x = float(obj_spec.get("x", 0.0))
            z = float(obj_spec.get("z", 50.0))
            rot_y = float(obj_spec.get("rotY", 0.0))
            sc = float(obj_spec.get("scale", 1.0))
            key = f"{kind}:{round(x, 1)}:{round(z, 1)}"
            if key in placed_keys:
                continue
            placed_keys.add(key)

            root = bpy.data.objects.new(f"Prop_{kind}_{len(placed_keys)}", None)
            root.location = Vector((x, -z, float(obj_spec.get("groundY", obj_spec.get("y", 0.0)))))
            root.rotation_euler = Euler((0, 0, rot_y), "XYZ")
            root.scale = Vector((sc, sc, sc))
            link_to_collection(root, col)

            if kind in ("tree", "palm"):
                add_primitive("cylinder", f"Trunk_{len(placed_keys)}", location=(0, 0, 1.8), scale=(0.45, 0.45, 3.6), material=wood_mat, collection=col, parent=root)
                add_primitive("sphere", f"Crown_{len(placed_keys)}", location=(0, 0, 3.9), scale=(2.5, 2.5, 2.1), material=leaf_mat, collection=col, parent=root)
            elif kind in ("warship", "boat"):
                hull_scale = (4.2, 13.0, 2.0) if kind == "warship" else (2.0, 5.2, 1.0)
                add_primitive("cube", f"Hull_{len(placed_keys)}", location=(0, 0, 0.9), scale=hull_scale, material=wood_mat, collection=col, parent=root, smooth=False)
                if kind == "warship":
                    add_primitive("cylinder", f"Mast_{len(placed_keys)}", location=(0, 0.5, 5.5), scale=(0.28, 0.28, 8.2), material=wood_mat, collection=col, parent=root)
                    add_primitive("cube", f"Sail_{len(placed_keys)}", location=(0, 0.2, 5.8), scale=(4.8, 0.14, 4.2), material=cloth_mat, collection=col, parent=root, smooth=False)
            elif kind == "cannon":
                add_primitive("cylinder", f"Barrel_{len(placed_keys)}", location=(0, 0.3, 0.85), scale=(0.42, 0.42, 2.1), rotation=(math.pi * 0.45, 0, 0), material=iron_mat, collection=col, parent=root)
                add_primitive("cube", f"Carriage_{len(placed_keys)}", location=(0, -0.1, 0.45), scale=(0.9, 1.3, 0.5), material=wood_mat, collection=col, parent=root, smooth=False)
            elif kind in ("desk", "table", "bench"):
                add_primitive("cube", f"Top_{len(placed_keys)}", location=(0, 0, 0.85), scale=(1.9, 1.0, 0.12), material=wood_mat, collection=col, parent=root, smooth=False)
                for lx in (-0.8, 0.8):
                    for ly in (-0.38, 0.38):
                        add_primitive("cube", f"Leg_{len(placed_keys)}_{lx}_{ly}", location=(lx, ly, 0.4), scale=(0.12, 0.12, 0.8), material=wood_mat, collection=col, parent=root, smooth=False)
            elif kind in ("tent", "camp"):
                add_primitive("cone", f"Tent_{len(placed_keys)}", location=(0, 0, 1.4), scale=(3.0, 3.0, 2.8), material=cloth_mat, collection=col, parent=root, smooth=False)
            elif kind in ("document", "newspaper"):
                add_primitive("cube", f"Sheet_{len(placed_keys)}", location=(0, 0, 0.92), scale=(0.75, 0.55, 0.04), material=paper_mat, collection=col, parent=root, smooth=False)
            elif kind == "flag":
                add_primitive("cylinder", f"Pole_{len(placed_keys)}", location=(0, 0, 2.2), scale=(0.1, 0.1, 4.4), material=wood_mat, collection=col, parent=root)
                add_primitive("cube", f"Banner_{len(placed_keys)}", location=(0.75, 0, 3.8), scale=(1.5, 0.06, 0.95), material=make_material(f"Flag_{len(placed_keys)}", "#b91c1c", roughness=0.7), collection=col, parent=root, smooth=False)
            elif kind in ("lantern", "lamp"):
                add_primitive("cylinder", f"Post_{len(placed_keys)}", location=(0, 0, 1.5), scale=(0.14, 0.14, 3.0), material=iron_mat, collection=col, parent=root)
                add_primitive("sphere", f"Bulb_{len(placed_keys)}", location=(0, 0, 3.05), scale=(0.35, 0.35, 0.42), material=glow_mat, collection=col, parent=root)
                l_data = bpy.data.lights.new(f"LanternLight_{len(placed_keys)}", type="POINT")
                l_data.energy = 160.0
                l_data.color = (1.0, 0.72, 0.38)
                l_data.shadow_soft_size = 0.35
                l_obj = bpy.data.objects.new(f"LanternLight_{len(placed_keys)}", l_data)
                l_obj.location = Vector((0, 0, 3.05))
                link_to_collection(l_obj, col)
                l_obj.parent = root
            elif kind == "boulder":
                add_primitive("sphere", f"Boulder_{len(placed_keys)}", location=(0, 0, 0.7), scale=(2.1, 1.8, 1.4), material=stone_mat, collection=col, parent=root)
            elif kind in ("potato_patch", "crops"):
                add_primitive("cube", f"Soil_{len(placed_keys)}", location=(0, 0, 0.08), scale=(3.6, 2.8, 0.16), material=wood_mat, collection=col, parent=root, smooth=False)
                for px in (-1.0, 0.0, 1.0):
                    for py in (-0.7, 0.7):
                        add_primitive("sphere", f"Crop_{len(placed_keys)}_{px}_{py}", location=(px, py, 0.35), scale=(0.55, 0.55, 0.42), material=leaf_mat, collection=col, parent=root)
            else:
                add_primitive("cube", f"Box_{len(placed_keys)}", location=(0, 0, 0.45), scale=(0.95, 0.95, 0.9), material=brass_mat if kind == "thermometer" else wood_mat, collection=col, parent=root, smooth=False)


def create_held_props(aid, arm_r, col):
    wood_mat = make_material("WeaponWood", "#5a3a22", roughness=0.68)
    steel_mat = make_material("WeaponSteel", "#374151", roughness=0.35, metallic=0.85)
    paper_mat = make_material("PropDoc", "#f3ead4", roughness=0.82)
    clay_mat = make_material("PropPot", "#b45309", roughness=0.65)
    props = {}

    # Rifle / musket
    rifle = add_primitive("cube", f"{aid}_PropRifle", location=(0, 0.42, -0.50), scale=(0.08, 1.25, 0.10), material=wood_mat, collection=col, parent=arm_r, smooth=False)
    add_primitive("cylinder", f"{aid}_PropRifleBarrel", location=(0, 0.45, 0.06), scale=(0.04, 0.04, 0.9), rotation=(math.pi * 0.5, 0, 0), material=steel_mat, collection=col, parent=rifle)
    rifle.hide_render = True
    rifle.hide_viewport = True
    props["rifle"] = rifle

    # Sword
    sword = add_primitive("cube", f"{aid}_PropSword", location=(0, 0.38, -0.52), scale=(0.04, 0.95, 0.08), material=steel_mat, collection=col, parent=arm_r, smooth=False)
    sword.hide_render = True
    sword.hide_viewport = True
    props["sword"] = sword

    # Hammer
    hammer = add_primitive("cylinder", f"{aid}_PropHammer", location=(0, 0.25, -0.52), scale=(0.05, 0.05, 0.65), rotation=(math.pi * 0.5, 0, 0), material=wood_mat, collection=col, parent=arm_r)
    add_primitive("cube", f"{aid}_PropHammerHead", location=(0, 0.28, 0), scale=(0.24, 0.14, 0.14), material=steel_mat, collection=col, parent=hammer, smooth=False)
    hammer.hide_render = True
    hammer.hide_viewport = True
    props["hammer"] = hammer

    # Document / Pot
    doc = add_primitive("cube", f"{aid}_PropDoc", location=(0, 0.16, -0.52), scale=(0.28, 0.03, 0.36), material=paper_mat, collection=col, parent=arm_r, smooth=False)
    doc.hide_render = True
    doc.hide_viewport = True
    props["document"] = doc

    pot = add_primitive("sphere", f"{aid}_PropPot", location=(0, 0.14, -0.55), scale=(0.28, 0.28, 0.30), material=clay_mat, collection=col, parent=arm_r)
    pot.hide_render = True
    pot.hide_viewport = True
    props["pot"] = pot

    return props


def create_actor_rig(aid, outfit, col):
    species = str(outfit.get("species") or "human").lower()
    build = str(outfit.get("build") or "adult").lower()

    root = bpy.data.objects.new(f"ActorRoot_{aid}", None)
    link_to_collection(root, col)

    skin_col = outfit.get("skin") or "#e6b89c"
    shirt_col = outfit.get("top") or outfit.get("jacket") or outfit.get("shirt") or outfit.get("coat") or "#3b5998"
    sari_col = outfit.get("sari") or outfit.get("dress")
    pants_col = outfit.get("dhoti") or outfit.get("shorts") or outfit.get("pants") or sari_col or "#363b47"
    shoe_col = outfit.get("boots") or outfit.get("shoe") or (skin_col if outfit.get("barefoot") else "#241d18")
    hat_col = outfit.get("pagri") or outfit.get("cap") or outfit.get("hatCol") or "#2a2826"
    hair_col = outfit.get("hairWhite") or outfit.get("hairCol") or outfit.get("hair") or "#3a281d"

    skin_mat = make_material(f"{aid}_skin", skin_col, roughness=0.52, subsurface=0.14)
    shirt_mat = make_material(f"{aid}_shirt", shirt_col, roughness=0.72)
    pants_mat = make_material(f"{aid}_pants", pants_col, roughness=0.76)
    shoe_mat = make_material(f"{aid}_shoe", shoe_col, roughness=0.50)
    hat_mat = make_material(f"{aid}_hat", hat_col, roughness=0.65)
    hair_mat = make_material(f"{aid}_hair", hair_col, roughness=0.70)
    eye_mat = make_material("SharedEyeWhite", "#f7f7f7", roughness=0.18)
    pupil_mat = make_material("SharedEyePupil", "#141418", roughness=0.12)
    mouth_mat = make_material("SharedMouthDark", "#3a1216", roughness=0.6)

    parts = {"root": root, "species": species, "build": build}

    quadrupeds = ("pig", "dog", "bear", "fox", "lion", "cat")
    if species in quadrupeds:
        body_col = outfit.get("skin") or outfit.get("jacket") or ("#f0a4b2" if species == "pig" else "#b89f82")
        body_mat = make_material(f"{aid}_fur", body_col, roughness=0.68, subsurface=0.10)
        snout_col = outfit.get("muzzle") or ("#f68ca1" if species == "pig" else outfit.get("belly") or body_col)
        snout_mat = make_material(f"{aid}_snout", snout_col, roughness=0.55)

        body_scale = (0.74, 1.15, 0.68) if species in ("pig", "bear") else (0.52, 0.96, 0.52)
        body = add_primitive("sphere", f"{aid}_Body", location=(0, 0, 0.68), scale=body_scale, material=body_mat, collection=col, parent=root)
        head = add_primitive("sphere", f"{aid}_Head", location=(0, 0.60, 0.92), scale=(0.56, 0.56, 0.52), material=body_mat, collection=col, parent=root)
        if species == "lion":
            add_primitive("sphere", f"{aid}_Mane", location=(0, 0.48, 0.94), scale=(0.78, 0.45, 0.78), material=make_material(f"{aid}_mane", "#92400e", roughness=0.8), collection=col, parent=head)
        add_primitive("cylinder", f"{aid}_Snout", location=(0, 0.88, 0.88), scale=(0.24, 0.24, 0.22), rotation=(math.pi * 0.5, 0, 0), material=snout_mat, collection=col, parent=root)
        for sx in (-0.15, 0.15):
            add_primitive("sphere", f"{aid}_Eye_{sx}", location=(sx, 0.84, 1.00), scale=(0.09, 0.06, 0.09), material=eye_mat, collection=col, parent=root)
            add_primitive("sphere", f"{aid}_Pupil_{sx}", location=(sx, 0.87, 1.00), scale=(0.045, 0.04, 0.05), material=pupil_mat, collection=col, parent=root)
        jaw = add_primitive("cube", f"{aid}_Mouth", location=(0, 0.86, 0.78), scale=(0.18, 0.08, 0.04), material=mouth_mat, collection=col, parent=root, smooth=False)
        for sx in (-0.18, 0.18):
            add_primitive("cone", f"{aid}_Ear_{sx}", location=(sx, 0.56, 1.18), scale=(0.14, 0.10, 0.18), material=body_mat, collection=col, parent=root)
        legs = []
        for lx in (-0.20, 0.20):
            for ly in (-0.34, 0.34):
                leg = add_primitive("cylinder", f"{aid}_Leg_{lx}_{ly}", location=(lx, ly, 0.26), scale=(0.16, 0.16, 0.52), material=body_mat, collection=col, parent=root)
                legs.append(leg)
        parts.update({"body": body, "head": head, "jaw": jaw, "legs": legs})
        return parts

    # Stylized bipeds: humans + rabbit, monkey, frog, duck, robot
    is_robot = species == "robot"
    is_nonhuman_biped = species in ("rabbit", "monkey", "frog", "duck", "robot")
    torso_mat = make_material(f"{aid}_metal", skin_col, roughness=0.28, metallic=0.82) if is_robot else (skin_mat if is_nonhuman_biped else shirt_mat)
    head_mat = torso_mat if is_nonhuman_biped else skin_mat
    torso_w = 0.62 if build == "stout" else (0.42 if build == "kid" else 0.50)

    pelvis = add_primitive("sphere", f"{aid}_Pelvis", location=(0, 0, 0.90), scale=(torso_w * 0.88, 0.32, 0.34), material=pants_mat, collection=col, parent=root)
    torso = add_primitive("cylinder", f"{aid}_Torso", location=(0, 0, 1.28), scale=(torso_w, 0.34, 0.64), material=torso_mat, collection=col, parent=root)
    if outfit.get("sash"):
        add_primitive("cube", f"{aid}_Sash", location=(0, 0.02, 1.28), scale=(torso_w * 0.92, 0.36, 0.14), rotation=(0, 0.55, 0), material=make_material(f"{aid}_sash", outfit["sash"], roughness=0.65), collection=col, parent=root, smooth=False)

    head = bpy.data.objects.new(f"{aid}_HeadPivot", None)
    head.location = Vector((0, 0, 1.66))
    link_to_collection(head, col)
    head.parent = root

    add_primitive("sphere", f"{aid}_HeadMesh", location=(0, 0, 0.24), scale=(0.52, 0.50, 0.54), material=head_mat, collection=col, parent=head)
    if species == "duck":
        add_primitive("cube", f"{aid}_Bill", location=(0, 0.32, 0.16), scale=(0.24, 0.26, 0.08), material=make_material(f"{aid}_bill", outfit.get("muzzle") or "#f97316", roughness=0.45), collection=col, parent=head, smooth=False)
    elif species == "rabbit":
        for sx in (-0.13, 0.13):
            add_primitive("cone", f"{aid}_RabbitEar_{sx}", location=(sx, -0.02, 0.62), scale=(0.11, 0.08, 0.42), material=head_mat, collection=col, parent=head)
    elif species == "monkey":
        for sx in (-0.28, 0.28):
            add_primitive("sphere", f"{aid}_MonkeyEar_{sx}", location=(sx, 0.0, 0.24), scale=(0.14, 0.07, 0.16), material=head_mat, collection=col, parent=head)
    elif species == "robot":
        add_primitive("cube", f"{aid}_Visor", location=(0, 0.24, 0.27), scale=(0.36, 0.06, 0.12), material=make_material(f"{aid}_visor", "#0ea5e9", roughness=0.15, emission="#38bdf8", emission_strength=3.0), collection=col, parent=head, smooth=False)
        add_primitive("cylinder", f"{aid}_Antenna", location=(0, 0, 0.58), scale=(0.04, 0.04, 0.22), material=torso_mat, collection=col, parent=head)
    else:
        add_primitive("sphere", f"{aid}_HairCap", location=(0, -0.04, 0.34), scale=(0.53, 0.52, 0.38), material=hair_mat, collection=col, parent=head)
        add_primitive("sphere", f"{aid}_Nose", location=(0, 0.25, 0.22), scale=(0.09, 0.12, 0.09), material=skin_mat, collection=col, parent=head)

    if outfit.get("beard"):
        b_size = float(outfit.get("beardSize", 1.0))
        add_primitive("sphere", f"{aid}_Beard", location=(0, 0.14, 0.05), scale=(0.38, 0.32, 0.28 * b_size), material=make_material(f"{aid}_beard", outfit["beard"], roughness=0.8), collection=col, parent=head)
    if outfit.get("moustache"):
        add_primitive("cube", f"{aid}_Moustache", location=(0, 0.25, 0.15), scale=(0.24, 0.07, 0.06), material=make_material(f"{aid}_moust", outfit["moustache"], roughness=0.78), collection=col, parent=head, smooth=False)

    eye_l = add_primitive("sphere", f"{aid}_EyeL", location=(-0.11, 0.22, 0.27), scale=(0.085, 0.05, 0.095), material=eye_mat, collection=col, parent=head)
    eye_r = add_primitive("sphere", f"{aid}_EyeR", location=(0.11, 0.22, 0.27), scale=(0.085, 0.05, 0.095), material=eye_mat, collection=col, parent=head)
    add_primitive("sphere", f"{aid}_PupilL", location=(-0.11, 0.245, 0.27), scale=(0.042, 0.03, 0.05), material=pupil_mat, collection=col, parent=head)
    add_primitive("sphere", f"{aid}_PupilR", location=(0.11, 0.245, 0.27), scale=(0.042, 0.03, 0.05), material=pupil_mat, collection=col, parent=head)
    jaw = add_primitive("cube", f"{aid}_Mouth", location=(0, 0.24, 0.11), scale=(0.15, 0.05, 0.03), material=mouth_mat, collection=col, parent=head, smooth=False)

    hat_kind = str(outfit.get("hat") or ("pagri" if outfit.get("pagri") else "none")).lower()
    if hat_kind not in ("none", "hair"):
        if hat_kind == "crown":
            add_primitive("cylinder", f"{aid}_HatCrown", location=(0, 0, 0.50), scale=(0.38, 0.38, 0.18), material=make_material(f"{aid}_gold", "#eab308", roughness=0.25, metallic=0.9), collection=col, parent=head)
        elif hat_kind in ("shako", "shako_tall"):
            h_sh = 0.36 if hat_kind == "shako_tall" else 0.25
            add_primitive("cylinder", f"{aid}_Shako", location=(0, 0, 0.45 + h_sh * 0.4), scale=(0.44, 0.44, h_sh), material=hat_mat, collection=col, parent=head)
        elif hat_kind == "pagri":
            add_primitive("sphere", f"{aid}_Pagri", location=(0, -0.02, 0.44), scale=(0.58, 0.56, 0.30), material=hat_mat, collection=col, parent=head)
        elif hat_kind in ("tricorn", "tophat", "kepi", "helmet", "cap", "chef"):
            add_primitive("cylinder", f"{aid}_HatBrim", location=(0, 0, 0.45), scale=(0.64, 0.64, 0.06), material=hat_mat, collection=col, parent=head)
            add_primitive("cylinder", f"{aid}_HatTop", location=(0, 0, 0.56), scale=(0.42, 0.42, 0.24), material=hat_mat, collection=col, parent=head)
        else:
            add_primitive("cone", f"{aid}_HatCone", location=(0, 0, 0.49), scale=(0.64, 0.64, 0.24), material=hat_mat, collection=col, parent=head)

    arm_l = bpy.data.objects.new(f"{aid}_ArmLPivot", None)
    arm_l.location = Vector((-(torso_w * 0.62 + 0.02), 0, 1.50))
    link_to_collection(arm_l, col)
    arm_l.parent = root
    add_primitive("cylinder", f"{aid}_ArmLMesh", location=(0, 0, -0.26), scale=(0.14, 0.14, 0.52), material=torso_mat, collection=col, parent=arm_l)
    add_primitive("sphere", f"{aid}_HandL", location=(0, 0, -0.54), scale=(0.13, 0.13, 0.13), material=head_mat, collection=col, parent=arm_l)

    arm_r = bpy.data.objects.new(f"{aid}_ArmRPivot", None)
    arm_r.location = Vector((torso_w * 0.62 + 0.02, 0, 1.50))
    link_to_collection(arm_r, col)
    arm_r.parent = root
    add_primitive("cylinder", f"{aid}_ArmRMesh", location=(0, 0, -0.26), scale=(0.14, 0.14, 0.52), material=torso_mat, collection=col, parent=arm_r)
    add_primitive("sphere", f"{aid}_HandR", location=(0, 0, -0.54), scale=(0.13, 0.13, 0.13), material=head_mat, collection=col, parent=arm_r)

    leg_l = bpy.data.objects.new(f"{aid}_LegLPivot", None)
    leg_l.location = Vector((-0.14, 0, 0.84))
    link_to_collection(leg_l, col)
    leg_l.parent = root
    add_primitive("cylinder", f"{aid}_LegLMesh", location=(0, 0, -0.38), scale=(0.16, 0.16, 0.74), material=pants_mat, collection=col, parent=leg_l)
    add_primitive("cube", f"{aid}_ShoeL", location=(0, 0.06, -0.78), scale=(0.18, 0.28, 0.12), material=shoe_mat, collection=col, parent=leg_l, smooth=False)

    leg_r = bpy.data.objects.new(f"{aid}_LegRPivot", None)
    leg_r.location = Vector((0.14, 0, 0.84))
    link_to_collection(leg_r, col)
    leg_r.parent = root
    add_primitive("cylinder", f"{aid}_LegRMesh", location=(0, 0, -0.38), scale=(0.16, 0.16, 0.74), material=pants_mat, collection=col, parent=leg_r)
    add_primitive("cube", f"{aid}_ShoeR", location=(0, 0.06, -0.78), scale=(0.18, 0.28, 0.12), material=shoe_mat, collection=col, parent=leg_r, smooth=False)

    props = create_held_props(aid, arm_r, col)

    parts.update({
        "pelvis": pelvis,
        "torso": torso,
        "head": head,
        "eye_l": eye_l,
        "eye_r": eye_r,
        "jaw": jaw,
        "arm_l": arm_l,
        "arm_r": arm_r,
        "leg_l": leg_l,
        "leg_r": leg_r,
        "props": props,
    })
    return parts


def setup_world_and_lights(manifest, col):
    world = bpy.data.worlds.new("StudioWorld")
    bpy.context.scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputWorld")
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Strength"].default_value = 0.85
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])

    sun_data = bpy.data.lights.new("KeySun", type="SUN")
    sun_data.energy = 3.2
    sun_data.angle = math.radians(2.8)
    sun_obj = bpy.data.objects.new("KeySun", sun_data)
    link_to_collection(sun_obj, col)

    fill_data = bpy.data.lights.new("SkyFill", type="AREA")
    fill_data.energy = 600.0
    fill_data.size = 18.0
    fill_obj = bpy.data.objects.new("SkyFill", fill_data)
    fill_obj.location = Vector((0, -50, 22))
    link_to_collection(fill_obj, col)

    rim_data = bpy.data.lights.new("CinematicRim", type="SUN")
    rim_data.energy = 1.4
    rim_data.angle = math.radians(6.0)
    rim_obj = bpy.data.objects.new("CinematicRim", rim_data)
    link_to_collection(rim_obj, col)

    cam_data = bpy.data.cameras.new("StudioCamera")
    cam_data.sensor_fit = "VERTICAL"
    cam_data.clip_start = 0.15
    cam_data.clip_end = 1500.0
    cam_obj = bpy.data.objects.new("StudioCamera", cam_data)
    link_to_collection(cam_obj, col)
    bpy.context.scene.camera = cam_obj

    # Reusable cartoon FX mesh pool (burst / smoke / explosion / stars)
    fx_burst_mat = make_material("FXBurst", "#fde047", roughness=0.25, emission="#f97316", emission_strength=9.0)
    fx_smoke_mat = make_material("FXSmoke", "#d6d3d1", roughness=0.92)
    fx_pool = []
    for i in range(6):
        fx_obj = add_primitive("sphere", f"StudioFX_{i}", location=(0, 0, -200), scale=(1, 1, 1), material=fx_burst_mat if i % 2 == 0 else fx_smoke_mat, collection=col)
        fx_obj.hide_render = True
        fx_obj.hide_viewport = True
        fx_pool.append(fx_obj)

    return {
        "world_bg": bg,
        "sun": sun_obj,
        "fill": fill_obj,
        "rim": rim_obj,
        "cam": cam_obj,
        "fx_pool": fx_pool,
    }


def configure_render_engine(scene, engine_name, samples, width, height, device_pref, tex_spec):
    available = {e.identifier for e in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items}
    req = (engine_name or "EEVEE").upper()
    if req in ("CYCLES",):
        scene.render.engine = "CYCLES"
    else:
        scene.render.engine = "BLENDER_EEVEE_NEXT" if "BLENDER_EEVEE_NEXT" in available else "BLENDER_EEVEE"

    scene.render.resolution_x = int(width)
    scene.render.resolution_y = int(height)
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "JPEG"
    scene.render.image_settings.quality = 92
    if hasattr(scene.render, "use_persistent_data"):
        scene.render.use_persistent_data = False

    # Color management (AgX if supported, otherwise Filmic)
    try:
        scene.view_settings.view_transform = "AgX"
    except Exception:
        try:
            scene.view_settings.view_transform = "Filmic"
        except Exception:
            pass
    try:
        scene.view_settings.look = "Medium High Contrast"
    except Exception:
        pass
    exposure = float((tex_spec or {}).get("exposure", 1.0))
    scene.view_settings.exposure = math.log2(max(0.4, exposure))

    if scene.render.engine == "CYCLES":
        scene.cycles.samples = int(samples)
        scene.cycles.use_adaptive_sampling = True
        scene.cycles.adaptive_threshold = 0.025
        scene.cycles.use_denoising = True
        try:
            scene.cycles.denoiser = "OPENIMAGEDENOISE"
        except Exception:
            pass
        scene.cycles.max_bounces = 4
        scene.cycles.diffuse_bounces = 2
        scene.cycles.glossy_bounces = 2
        scene.cycles.transparent_max_bounces = 4

        selected_gpu = False
        if device_pref != "cpu":
            try:
                cprefs = bpy.context.preferences.addons["cycles"].preferences
                for backend in ("OPTIX", "CUDA", "HIP", "ONEAPI", "METAL"):
                    try:
                        cprefs.compute_device_type = backend
                        cprefs.get_devices()
                        gpus = [d for d in cprefs.devices if d.type != "CPU"]
                        if gpus:
                            for d in cprefs.devices:
                                d.use = True
                            scene.cycles.device = "GPU"
                            selected_gpu = True
                            break
                    except Exception:
                        continue
            except Exception:
                pass
        if not selected_gpu:
            scene.cycles.device = "CPU"
    else:
        if hasattr(scene.eevee, "taa_render_samples"):
            scene.eevee.taa_render_samples = max(8, int(samples))
        if hasattr(scene.eevee, "use_gtao"):
            scene.eevee.use_gtao = True
        if hasattr(scene.eevee, "use_shadows"):
            scene.eevee.use_shadows = True


def apply_frame_state(manifest, rigs, scene_handles, frame_idx):
    frames = manifest["frames"]
    if not frames:
        return
    idx = max(0, min(len(frames) - 1, int(frame_idx)))
    fs = frames[idx]
    tex = (manifest.get("artDirection") or {}).get("texture") or {}

    # 1. Camera Pose + Lens + Roll + DoF
    cam_obj = scene_handles["cam"]
    cam_data = cam_obj.data
    cam_state = fs["cam"]
    c_pos = t2b(cam_state["pos"])
    c_look = t2b(cam_state["look"])
    direction = c_look - c_pos
    if direction.length < 1e-4:
        direction = Vector((0, 1, 0))
    rot_mat = direction.to_track_quat("-Z", "Y").to_matrix()
    roll_rad = math.radians(float(cam_state.get("roll", 0.0)))
    if abs(roll_rad) > 1e-5:
        rot_mat = rot_mat @ Matrix.Rotation(roll_rad, 3, "Z")
    cam_obj.location = c_pos
    cam_obj.rotation_euler = rot_mat.to_euler()
    cam_data.angle = math.radians(max(12.0, min(110.0, float(cam_state.get("fov", 45.0)))))

    dof = fs.get("dof") or {}
    c_inf = float(dof.get("cInf", 0.0))
    if c_inf > 0.05:
        cam_data.dof.use_dof = True
        cam_data.dof.focus_distance = max(0.5, float(dof.get("focus", (c_look - c_pos).length)))
        cam_data.dof.aperture_fstop = max(1.8, 12.0 / max(0.4, c_inf * 2.5))
    else:
        cam_data.dof.use_dof = False

    # 2. World & Three-Point Sun / Fill / Rim Lighting
    light = fs["light"]
    az = math.radians(float(light.get("az", 112.0)))
    el = math.radians(float(light.get("el", 45.0)))
    sun_dir = Vector((math.cos(el) * math.cos(az), -math.cos(el) * math.sin(az), math.sin(el))).normalized()

    key_mult = float(tex.get("keyLightIntensity", 1.0))
    amb_mult = float(tex.get("ambientIntensity", 1.0))
    rim_mult = float(tex.get("rimLightIntensity", 0.9))

    sun_obj = scene_handles["sun"]
    sun_obj.rotation_euler = (-sun_dir).to_track_quat("-Z", "Y").to_euler()
    sun_col = light.get("sun", [1.2, 1.1, 0.97])
    sun_obj.data.color = (min(1.0, sun_col[0]), min(1.0, sun_col[1]), min(1.0, sun_col[2]))
    sun_obj.data.energy = 2.8 * key_mult * max(sun_col)

    rim_dir = Vector((-sun_dir.x, -sun_dir.y, max(0.28, sun_dir.z * 0.65))).normalized()
    rim_obj = scene_handles["rim"]
    rim_obj.rotation_euler = (-rim_dir).to_track_quat("-Z", "Y").to_euler()
    rim_obj.data.energy = 1.6 * rim_mult

    fill_obj = scene_handles["fill"]
    fill_obj.location = Vector((c_look.x, c_look.y, c_look.z + 16.0))
    amb_col = light.get("amb", [0.35, 0.36, 0.45])
    fill_obj.data.color = rgb_to_lin(amb_col)
    fill_obj.data.energy = 750.0 * amb_mult * max(0.3, max(amb_col))

    bg = scene_handles["world_bg"]
    hor_col = hex_to_rgba(light.get("mid", "#8fb7e6"))
    bg.inputs["Color"].default_value = hor_col
    bg.inputs["Strength"].default_value = 0.65 * amb_mult

    # 3. Articulated Characters, Crowds & Animals
    active_ids = set()
    for a_state in fs.get("actors", []):
        aid = str(a_state["id"])
        rig = rigs.get(aid)
        if not rig:
            continue
        visible = a_state.get("visible", True) is not False
        active_ids.add(aid)
        root = rig["root"]
        root.hide_render = not visible
        root.hide_viewport = not visible
        if not visible:
            continue

        opts = a_state.get("opts") or {}
        mode = str(opts.get("mode", "stand")).lower()
        ax, az_three = a_state["pos"]
        ay = float(a_state.get("y", 0.0)) + float(a_state.get("lift", 0.0))
        if mode == "sit":
            ay -= 0.35
        elif mode == "fall":
            ay += 0.25
        root.location = Vector((float(ax), -float(az_three), ay))
        sc = float(a_state.get("scale", 1.0))
        if rig.get("build") == "kid":
            sc *= 0.78
        root.scale = Vector((sc, sc, sc))

        dx, dz = a_state.get("dir", [0.0, 1.0])
        yaw = math.atan2(float(dx), -float(dz))
        fall_pitch = 1.35 if mode == "fall" else 0.0
        root.rotation_euler = Euler((fall_pitch, float(a_state.get("roll", 0.0)), yaw), "XYZ")

        walk_phase = float(opts.get("phase", opts.get("walkPhase", 0.0)))
        is_moving = mode in ("walk", "run", "march", "stroll")
        stride_amp = float(opts.get("strideAmp", 1.15 if mode == "run" else (0.9 if is_moving else 0.0)))
        mouth = float(opts.get("talkMouth", opts.get("mouth", 0.0)))
        blink = float(opts.get("blink", 0.0))
        head_nod = float(opts.get("headTilt", opts.get("headNod", 0.0)))
        head_turn = float(opts.get("tilt", opts.get("headTurn", 0.0)))

        if "legs" in rig:
            legs = rig.get("legs") or []
            for li, leg in enumerate(legs):
                phase_off = 0.0 if li in (0, 3) else math.pi
                leg.rotation_euler = Euler((math.sin(walk_phase + phase_off) * 0.45 * stride_amp, 0, 0), "XYZ")
            jaw = rig.get("jaw")
            if jaw:
                jaw.scale = Vector((0.18, 0.08, 0.04 + 0.12 * max(0.0, min(1.0, mouth))))
        else:
            swing = math.sin(walk_phase) * 0.65 * stride_amp
            if "leg_l" in rig:
                rig["leg_l"].rotation_euler = Euler((-1.35 if mode == "sit" else swing, 0, 0), "XYZ")
            if "leg_r" in rig:
                rig["leg_r"].rotation_euler = Euler((-1.35 if mode == "sit" else -swing, 0, 0), "XYZ")

            arm_l_pose = opts.get("armL")
            arm_r_pose = opts.get("armR")
            if "arm_l" in rig:
                pitch_l = -swing * 0.8
                roll_l = 0.08
                if arm_l_pose in ("up", "wave"):
                    pitch_l = 2.4 + 0.35 * math.sin(frame_idx * 0.45)
                    roll_l = 0.35
                elif arm_l_pose in ("point", "aim"):
                    pitch_l = 1.45
                elif arm_l_pose == "hip":
                    pitch_l = 0.45
                    roll_l = 0.45
                rig["arm_l"].rotation_euler = Euler((pitch_l, roll_l, 0), "XYZ")

            if "arm_r" in rig:
                pitch_r = swing * 0.8
                roll_r = -0.08
                if mode == "hammer":
                    pitch_r = 1.6 + 0.9 * math.sin(frame_idx * 0.5)
                elif arm_r_pose in ("up", "wave", "raise"):
                    pitch_r = 2.4 + 0.35 * math.cos(frame_idx * 0.45)
                    roll_r = -0.35
                elif arm_r_pose in ("point", "aim") or opts.get("prop") in ("rifle", "musket", "shotgun", "pistol"):
                    pitch_r = 1.48
                elif arm_r_pose == "hip":
                    pitch_r = 0.45
                    roll_r = -0.45
                rig["arm_r"].rotation_euler = Euler((pitch_r, roll_r, 0), "XYZ")

            held_prop = str(opts.get("prop") or "").lower()
            mapped_prop = "rifle" if held_prop in ("rifle", "musket", "shotgun", "pistol") else held_prop
            for p_key, p_obj in (rig.get("props") or {}).items():
                show_p = p_key == mapped_prop
                p_obj.hide_render = not show_p
                p_obj.hide_viewport = not show_p

            if "head" in rig:
                rig["head"].rotation_euler = Euler((head_nod * 0.08, 0, head_turn * 0.15), "XYZ")
            for ek in ("eye_l", "eye_r"):
                if ek in rig:
                    rig[ek].scale = Vector((0.085, 0.05, max(0.01, 0.095 * (1.0 - blink))))
            if "jaw" in rig:
                jaw_h = 0.03 + 0.13 * max(0.0, min(1.0, mouth))
                if str(opts.get("expr", "")) in ("shock", "laugh"):
                    jaw_h = max(jaw_h, 0.09)
                rig["jaw"].scale = Vector((0.15, 0.05, jaw_h))

    for aid, rig in rigs.items():
        if aid not in active_ids:
            rig["root"].hide_render = True
            rig["root"].hide_viewport = True

    # 4. FX bursts / smoke / stars
    fx_list = fs.get("fx") or []
    for i, fx_obj in enumerate(scene_handles.get("fx_pool") or []):
        if i < len(fx_list):
            fx_item = fx_list[i]
            pos = fx_item.get("pos") or [0, 0, 0]
            sz = max(0.2, float(fx_item.get("size", 1.0)) * (0.6 + 0.6 * float(fx_item.get("t", 0.5))))
            fx_obj.location = t2b(pos)
            fx_obj.scale = Vector((sz, sz, sz))
            fx_obj.hide_render = False
            fx_obj.hide_viewport = False
        else:
            fx_obj.hide_render = True
            fx_obj.hide_viewport = True


def collect_actor_specs(manifest):
    by_id = {}
    char_by_id = {}
    for ch in manifest.get("characters", []):
        cid = str(ch["id"])
        char_by_id[cid] = ch
        by_id[cid] = ch.get("outfit") or {}

    for fs in manifest.get("frames", []):
        for act in fs.get("actors", []):
            aid = str(act["id"])
            if aid not in by_id:
                outfit = act.get("outfit")
                if not outfit:
                    # Fallback match base character ID (e.g. farmer_0 -> farmer)
                    base_cid = aid.rsplit("_", 1)[0]
                    if base_cid in char_by_id:
                        outfit = char_by_id[base_cid].get("outfit")
                by_id[aid] = outfit or {}
    return by_id


def main():
    args = parse_args()
    manifest_path = os.path.abspath(args.manifest)
    if not os.path.exists(manifest_path):
        raise FileNotFoundError(f"Scene manifest not found: {manifest_path}")

    with open(manifest_path, "r", encoding="utf-8") as f:
        manifest = json.load(f)

    clear_scene()
    scene = bpy.context.scene

    env_col = get_or_create_collection("01_Environment")
    props_col = get_or_create_collection("02_Props")
    cast_col = get_or_create_collection("03_Cast")
    lights_col = get_or_create_collection("04_LightsAndCamera")

    build_terrain(manifest, env_col)
    build_biome_landmarks(manifest, env_col)
    build_scene_objects(manifest, props_col)

    actor_specs = collect_actor_specs(manifest)
    rigs = {}
    for aid, outfit in actor_specs.items():
        rigs[aid] = create_actor_rig(aid, outfit, cast_col)

    scene_handles = setup_world_and_lights(manifest, lights_col)

    rc = manifest.get("renderConfig") or {}
    fps = int(manifest.get("fps", 30))
    total_frames = max(1, len(manifest.get("frames", [])))
    res = str(rc.get("resolution", "720x1280"))
    w, h = [int(x) for x in res.split("x")]
    if args.width > 0:
        w = args.width
    if args.height > 0:
        h = args.height

    engine = args.engine or rc.get("engine", "EEVEE")
    samples = args.samples if args.samples > 0 else int(rc.get("samples", 32))
    device_pref = args.device or rc.get("device", "auto")
    tex_spec = (manifest.get("artDirection") or {}).get("texture") or {}

    scene.render.fps = fps
    scene.frame_start = 0
    scene.frame_end = total_frames - 1
    configure_render_engine(scene, engine, samples, w, h, device_pref, tex_spec)

    bpy.app.handlers.frame_change_pre.clear()

    def _on_frame_change(scn):
        apply_frame_state(manifest, rigs, scene_handles, scn.frame_current)

    bpy.app.handlers.frame_change_pre.append(_on_frame_change)
    apply_frame_state(manifest, rigs, scene_handles, 0)

    if args.save_blend:
        os.makedirs(os.path.dirname(os.path.abspath(args.save_blend)), exist_ok=True)
        bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(args.save_blend))
        print(f"STUDIO_SAVED_BLEND {args.save_blend}", flush=True)

    if args.render:
        out_dir = os.path.abspath(args.out)
        os.makedirs(out_dir, exist_ok=True)
        f_start = max(0, args.frame_start if args.frame_start >= 0 else 0)
        f_end = min(total_frames - 1, args.frame_end if args.frame_end >= 0 else total_frames - 1)
        total_range = max(1, f_end - f_start + 1)

        for idx, frame_num in enumerate(range(f_start, f_end + 1)):
            scene.frame_set(frame_num)
            apply_frame_state(manifest, rigs, scene_handles, frame_num)
            out_file = os.path.join(out_dir, f"f{frame_num:04d}.jpg")
            scene.render.filepath = out_file
            bpy.ops.render.render(write_still=True)
            print(f"STUDIO_PROGRESS {idx + 1}/{total_range} frame={frame_num}", flush=True)

        print("STUDIO_RENDER_DONE", flush=True)


if __name__ == "__main__":
    main()
`;
}

export function getBlenderWorkerScript(): string {
  const sceneBuilderEmbedded = JSON.stringify(getBlenderSceneBuilderScript());
  return `#!/usr/bin/env python3
"""
AI Cartoon Shorts Studio - Laptop Blender Render Bridge Worker
Connects your local laptop Blender installation (Cycles / EEVEE) to AI Cartoon Shorts Studio.
Uses Python 3 standard library only (zero pip installs required).

Example:
  python3 blender_worker.py --server "http://localhost:3000" --token "blb_..."
"""

import argparse
import glob
import json
import os
import platform
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import zipfile

SCENE_BUILDER_SOURCE = ${sceneBuilderEmbedded}


def find_blender_executable(explicit_path=""):
    if explicit_path:
        if os.path.isfile(explicit_path):
            return explicit_path
        raise FileNotFoundError(f"Specified Blender executable not found: {explicit_path}")

    on_path = shutil.which("blender")
    if on_path:
        return on_path

    candidates = []
    system = platform.system()
    if system == "Darwin":
        candidates.extend([
            "/Applications/Blender.app/Contents/MacOS/Blender",
            os.path.expanduser("~/Applications/Blender.app/Contents/MacOS/Blender"),
        ])
    elif system == "Windows":
        candidates.extend(sorted(glob.glob(r"C:\\Program Files\\Blender Foundation\\Blender*\\blender.exe"), reverse=True))
        candidates.extend(sorted(glob.glob(os.path.expanduser(r"~\\AppData\\Local\\Programs\\Blender Foundation\\Blender*\\blender.exe")), reverse=True))
    else:
        candidates.extend([
            "/usr/bin/blender",
            "/usr/local/bin/blender",
            "/snap/bin/blender",
        ])

    for c in candidates:
        if os.path.isfile(c):
            return c
    raise FileNotFoundError("Could not find Blender automatically. Pass --blender /path/to/blender.")


def probe_blender_info(blender_bin):
    version_out = subprocess.check_output([blender_bin, "--version"], text=True, stderr=subprocess.STDOUT, timeout=15)
    first_line = version_out.strip().splitlines()[0] if version_out.strip() else "Blender"

    gpu_probe = """import bpy, json
devs = []
pref = bpy.context.preferences.addons.get('cycles')
cp = pref.preferences if pref else None
for b in ('OPTIX', 'CUDA', 'HIP', 'ONEAPI', 'METAL'):
    try:
        if cp:
            cp.compute_device_type = b
            cp.get_devices()
            for d in cp.devices:
                if d.type != 'CPU':
                    label = f'{b}:{d.name}'
                    if label not in devs:
                        devs.append(label)
    except Exception:
        pass
print('STUDIO_GPU:' + json.dumps(devs))
"""
    gpus = []
    try:
        out = subprocess.check_output(
            [blender_bin, "-b", "--factory-startup", "--python-expr", gpu_probe],
            text=True,
            stderr=subprocess.STDOUT,
            timeout=25,
        )
        for line in out.splitlines():
            if line.startswith("STUDIO_GPU:"):
                gpus = json.loads(line[len("STUDIO_GPU:"):])
                break
    except Exception:
        gpus = []
    return first_line, gpus


def api_request(base_url, token, method, path, body=None, content_type="application/json", timeout=60, cookie=""):
    url = base_url.rstrip("/") + path
    headers = {
        "Authorization": f"Bearer {token}",
        "Accept": "application/json",
        "User-Agent": "AICartoonShortsStudio-BlenderWorker/1.0",
    }
    if cookie:
        headers["Cookie"] = cookie
    data = None
    if body is not None:
        if isinstance(body, (dict, list)):
            data = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = "application/json"
        else:
            data = body
            headers["Content-Type"] = content_type
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            final_url = resp.geturl() or url
            ctype = (resp.headers.get("Content-Type") or "").lower()
            raw = resp.read()
            text = raw.decode("utf-8", errors="replace").strip()
            if "/__cookie_check" in final_url or "text/html" in ctype or text.startswith("<"):
                raise RuntimeError(
                    f"Server returned HTML instead of JSON (url={final_url}). "
                    "AI Studio dev preview URLs (ais-dev-*.run.app) gate un-cookied CLI requests behind /__cookie_check.html. "
                    "Use your Shared/deployed Cloud Run URL, localhost:3000, pass --cookie, or use the Offline Scene Kit."
                )
            if not text:
                return {}
            try:
                return json.loads(text)
            except json.JSONDecodeError as je:
                raise RuntimeError(f"Invalid JSON from {url} (status={resp.status}, ctype={ctype}): {text[:160]}") from je
    except urllib.error.HTTPError as e:
        raw_err = e.read().decode("utf-8", errors="replace").strip() if e.fp else ""
        if raw_err.startswith("<") or "text/html" in (e.headers.get("Content-Type") or "").lower():
            raise RuntimeError(
                f"HTTP {e.code} HTML error from {url}. Check deployment URL or reverse proxy configuration."
            ) from e
        try:
            err_json = json.loads(raw_err) if raw_err else {}
            msg = err_json.get("error") or raw_err or str(e)
        except json.JSONDecodeError:
            msg = raw_err[:160] or str(e)
        raise RuntimeError(f"HTTP {e.code}: {msg}") from e


def run_worker(args):
    blender_bin = find_blender_executable(args.blender)
    blender_version, gpus = probe_blender_info(blender_bin)
    worker_id = f"{socket.gethostname()}-{os.getpid()}"
    worker_name = args.name or socket.gethostname()
    plat = f"{platform.system()} {platform.machine()}"

    print(f"[Bridge] Detected {blender_version} at {blender_bin}", flush=True)
    print(f"[Bridge] GPUs: {', '.join(gpus) if gpus else 'CPU fallback'}", flush=True)
    print(f"[Bridge] Connecting to {args.server} as {worker_name}...", flush=True)

    last_hb = 0.0
    while True:
        now = time.time()
        if now - last_hb >= 8.0:
            try:
                api_request(args.server, args.token, "POST", "/api/blender/worker/heartbeat", {
                    "workerId": worker_id,
                    "workerName": worker_name,
                    "blenderVersion": blender_version,
                    "platform": plat,
                    "gpuDevices": gpus,
                }, cookie=args.cookie)
                if last_hb == 0.0:
                    print("[Bridge] Connected and ready for render jobs (Ctrl+C to stop).", flush=True)
                last_hb = now
            except Exception as e:
                print(f"[Bridge] Connection error: {e}", flush=True)
                time.sleep(5)
                continue

        try:
            res = api_request(args.server, args.token, "GET", f"/api/blender/worker/next?workerId={worker_id}", cookie=args.cookie)
        except Exception as e:
            print(f"[Bridge] Poll error: {e}", flush=True)
            time.sleep(4)
            continue

        job = res.get("job")
        if not job:
            time.sleep(3)
            continue

        job_id = job["jobId"]
        print(f"[Bridge] Claimed job {job_id} ({job.get('title', job.get('projectId'))}) [{job.get('engine', 'CYCLES')} @ {job.get('samples', 64)} samples]", flush=True)

        with tempfile.TemporaryDirectory(prefix="studio_blender_") as tmpdir:
            builder_py = os.path.join(tmpdir, "blender_scene_builder.py")
            manifest_json = os.path.join(tmpdir, "scene_manifest.json")
            frames_dir = os.path.join(tmpdir, "frames")
            os.makedirs(frames_dir, exist_ok=True)

            with open(builder_py, "w", encoding="utf-8") as f:
                f.write(SCENE_BUILDER_SOURCE)

            manifest = api_request(args.server, args.token, "GET", f"/api/blender/worker/jobs/{job_id}/manifest", timeout=120, cookie=args.cookie)
            with open(manifest_json, "w", encoding="utf-8") as f:
                json.dump(manifest, f)

            total_frames = len(manifest.get("frames", []))
            cmd = [
                blender_bin,
                "-b",
                "--factory-startup",
                "--python",
                builder_py,
                "--",
                "--manifest",
                manifest_json,
                "--out",
                frames_dir,
                "--render",
                "--engine",
                str(job.get("engine", "CYCLES")),
                "--samples",
                str(job.get("samples", 64)),
                "--device",
                str(job.get("device", "auto")),
            ]

            proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1)
            started_at = time.time()
            last_sent = 0.0
            cancelled = False
            try:
                assert proc.stdout is not None
                for line in proc.stdout:
                    s = line.strip()
                    if s.startswith("STUDIO_PROGRESS "):
                        parts = s.split()
                        done_str, total_str = parts[1].split("/")
                        done = int(done_str)
                        tot = max(1, int(total_str))
                        elapsed = max(0.1, time.time() - started_at)
                        fps_rate = done / elapsed
                        eta = int((tot - done) / fps_rate) if fps_rate > 0 else None
                        if done == tot or (time.time() - last_sent >= 1.5):
                            last_sent = time.time()
                            try:
                                p_res = api_request(
                                    args.server,
                                    args.token,
                                    "POST",
                                    f"/api/blender/worker/jobs/{job_id}/progress",
                                    {"renderedFrames": done, "totalFrames": tot, "etaSeconds": eta},
                                    cookie=args.cookie,
                                )
                                if p_res.get("cancelled"):
                                    print(f"[Bridge] Job {job_id} cancelled from Studio UI.", flush=True)
                                    cancelled = True
                                    proc.terminate()
                                    break
                            except Exception:
                                pass
                    elif "Error:" in s or "EXCEPTION" in s:
                        print(f"[Blender] {s}", flush=True)
                rc = proc.wait()
                if cancelled:
                    continue
                if rc != 0:
                    raise RuntimeError(f"Blender exited with status {rc}")

                frame_files = sorted(f for f in os.listdir(frames_dir) if f.endswith((".jpg", ".png")))
                if len(frame_files) < total_frames:
                    raise RuntimeError(f"Expected {total_frames} frames, got {len(frame_files)}")

                # Upload in <=10 MB batches so Cloud Run / reverse-proxy request size caps are never exceeded
                max_batch_bytes = 10 * 1024 * 1024
                batches = []
                cur = []
                cur_size = 0
                for fname in frame_files:
                    fsize = os.path.getsize(os.path.join(frames_dir, fname))
                    if cur and cur_size + fsize > max_batch_bytes:
                        batches.append(cur)
                        cur = []
                        cur_size = 0
                    cur.append(fname)
                    cur_size += fsize
                if cur:
                    batches.append(cur)

                print(f"[Bridge] Uploading {len(frame_files)} frames in {len(batches)} batch(es)...", flush=True)
                for b_idx, batch in enumerate(batches):
                    is_final = 1 if b_idx == len(batches) - 1 else 0
                    batch_zip = os.path.join(tmpdir, f"frames_batch_{b_idx}.zip")
                    with zipfile.ZipFile(batch_zip, "w", compression=zipfile.ZIP_STORED) as zf:
                        for fname in batch:
                            zf.write(os.path.join(frames_dir, fname), arcname=fname)
                    with open(batch_zip, "rb") as f:
                        zip_bytes = f.read()
                    api_request(
                        args.server,
                        args.token,
                        "POST",
                        f"/api/blender/worker/jobs/{job_id}/frames?batchIndex={b_idx}&finalize={is_final}",
                        body=zip_bytes,
                        content_type="application/zip",
                        timeout=300,
                        cookie=args.cookie,
                    )
                print(f"[Bridge] Job {job_id} uploaded & completed!", flush=True)
            except Exception as err:
                print(f"[Bridge] Job {job_id} failed: {err}", flush=True)
                try:
                    api_request(
                        args.server,
                        args.token,
                        "POST",
                        f"/api/blender/worker/jobs/{job_id}/progress",
                        {"error": str(err)},
                        cookie=args.cookie,
                    )
                except Exception:
                    pass


def main():
    parser = argparse.ArgumentParser(description="AI Cartoon Shorts Studio - Laptop Blender Worker")
    parser.add_argument("--server", required=True, help="Studio server URL (e.g. http://localhost:3000)")
    parser.add_argument("--token", required=True, help="Bridge access token from Stage 6")
    parser.add_argument("--blender", default="", help="Optional path to blender binary")
    parser.add_argument("--name", default="", help="Friendly name for this laptop")
    parser.add_argument("--cookie", default="", help="Optional Cookie header if connecting through an auth proxy")
    args = parser.parse_args()
    try:
        run_worker(args)
    except KeyboardInterrupt:
        print("[Bridge] Stopped by user.", flush=True)


if __name__ == "__main__":
    main()
`;
}

export function getBlenderKitReadme(projectTitle: string, resolution: string): string {
  const [w, h] = resolution.split('x');
  return `AI Cartoon Shorts Studio — Offline Blender High-Quality Scene Kit
====================================================================
Project: ${projectTitle}
Target Resolution: ${resolution} @ 30 fps

Files included:
  - scene_manifest.json    Full frame-by-frame camera, character, lighting, and terrain data
  - build_in_blender.py    Reconstructs the animated 3D world in Blender (Cycles / EEVEE)
  - subtitles.srt          Synchronized narration & dialogue subtitles
  - audio/master.wav       Mastered -14 LUFS voiceover + music + SFX (if generated)

Option A — Inspect & Tweak in Blender GUI:
  1. Open Blender 3.4+ / 4.x -> Scripting tab -> Open "build_in_blender.py" -> Run Script
     (Or launch from terminal: blender --python build_in_blender.py)
  2. Scrub the timeline or adjust Cycles lighting/materials as desired.

Option B — Headless High-Quality Cycles GPU/CPU Render:
  macOS:
    /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python build_in_blender.py -- --manifest scene_manifest.json --out frames --render --engine CYCLES --samples 64 --width ${w} --height ${h}
  Windows (PowerShell):
    & "C:\\Program Files\\Blender Foundation\\Blender 4.2\\blender.exe" -b --factory-startup --python build_in_blender.py -- --manifest scene_manifest.json --out frames --render --engine CYCLES --samples 64 --width ${w} --height ${h}
  Linux:
    blender -b --factory-startup --python build_in_blender.py -- --manifest scene_manifest.json --out frames --render --engine CYCLES --samples 64 --width ${w} --height ${h}

Then zip the rendered "frames/" folder (or encode an MP4) and upload it in Stage 6 ("Import Blender Render") to auto-mux audio and publish your final Short.
`;
}
