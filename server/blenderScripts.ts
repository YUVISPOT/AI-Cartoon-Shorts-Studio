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
import shutil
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
    parser.add_argument("--sprites-dir", default="", help="Optional directory containing baked *_sheet.png 2D character sprites")
    parser.add_argument("--save-blend", default="", help="Optional path to save generated .blend file")
    parser.add_argument("--render", action="store_true", help="Render animation frames to --out")
    parser.add_argument("--resume", action="store_true", help="Skip already rendered valid JPEG frames in --out")
    parser.add_argument("--engine", default="", help="Override engine: CYCLES or EEVEE")
    parser.add_argument("--samples", type=int, default=0, help="Override render samples")
    parser.add_argument("--device", default="auto", choices=["auto", "gpu", "cpu"], help="Cycles compute device")
    parser.add_argument("--width", type=int, default=0, help="Override output width")
    parser.add_argument("--height", type=int, default=0, help="Override output height")
    parser.add_argument("--frame-start", type=int, default=-1, help="Start frame override")
    parser.add_argument("--frame-end", type=int, default=-1, help="End frame override")
    parser.add_argument("--frame-step", type=int, default=0, help="Render cadence: 1=every frame, 2=on-2s cartoon step")
    return parser.parse_args(argv)


SPRITE_COLS = 8
SPRITE_ROWS = 3

SPRITE_CELLS = {
    "front_idle": (0, 0),
    "front_walk_0": (1, 0),
    "front_walk_1": (2, 0),
    "front_talk": (3, 0),
    "front_shock": (4, 0),
    "front_stern": (5, 0),
    "front_smile": (6, 0),
    "front_blink": (7, 0),
    "side_idle": (0, 1),
    "side_walk_0": (1, 1),
    "side_walk_1": (2, 1),
    "side_walk_2": (3, 1),
    "side_run_0": (4, 1),
    "side_run_1": (5, 1),
    "side_talk": (6, 1),
    "side_point": (7, 1),
    "front_worried": (0, 2),
    "front_laugh": (1, 2),
    "front_sad": (2, 2),
    "front_sit": (3, 2),
    "front_fall": (4, 2),
    "front_wave": (5, 2),
    "front_celebrate": (6, 2),
    "side_hammer": (7, 2),
}


def resolve_sprite_cell_key(view, opts):
    mode = str(opts.get("mode", "stand") or "stand").lower()
    action = str(opts.get("action", "") or "").lower()
    expr = str(opts.get("expr", "neutral") or "neutral").lower()
    talk_mouth = str(opts.get("talkMouth", "") or "")
    speaking = bool(talk_mouth and talk_mouth != "dash")
    blink = bool(opts.get("blink", 0))
    phase = float(opts.get("phase", opts.get("walkPhase", 0.0)) or 0.0)
    arm_l = str(opts.get("armL", "") or "").lower()
    arm_r = str(opts.get("armR", "") or "").lower()

    if mode == "fall" or action == "fall":
        return "front_fall"
    if mode == "sit" or action in ("sit", "sit_on"):
        return "front_sit"
    if mode == "hammer":
        return "side_hammer"

    if view == "side":
        if mode == "run" or action == "run":
            idx = int(((phase % 1.0) + 1.0) % 1.0 * 2.0) % 2
            return "side_run_0" if idx == 0 else "side_run_1"
        if mode in ("walk", "march", "stroll", "push") or action in ("walk", "march"):
            step = int(((phase % 1.0) + 1.0) % 1.0 * 3.0) % 3
            return f"side_walk_{step}"
        if speaking:
            return "side_talk"
        if action in ("point", "aim", "shoot") or arm_r == "point":
            return "side_point"
        return "side_idle"

    if action == "celebrate" or arm_r == "up" or arm_l == "up":
        return "front_celebrate"
    if action == "wave":
        return "front_wave"
    if speaking:
        return "front_talk"
    if blink:
        return "front_blink"
    if expr in ("shock", "dazed", "pained"):
        return "front_shock"
    if expr in ("stern", "stubborn", "squint", "strain"):
        return "front_stern"
    if expr in ("worried", "nervous"):
        return "front_worried"
    if expr == "sad":
        return "front_sad"
    if expr == "laugh":
        return "front_laugh"
    if expr in ("smile", "grin", "soft", "relief", "relief_open"):
        return "front_smile"
    if mode in ("walk", "march", "stroll"):
        step = int(((phase % 1.0) + 1.0) % 1.0 * 2.0) % 2
        return "front_walk_0" if step == 0 else "front_walk_1"
    return "front_idle"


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
    if kind in ("cube", "box", "rounded_box"):
        bmesh.ops.create_cube(bm, size=1.0)
    elif kind == "sphere":
        bmesh.ops.create_uvsphere(bm, u_segments=20, v_segments=14, radius=0.5)
    elif kind == "cylinder":
        bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=18, radius1=0.5, radius2=0.5, depth=1.0)
    elif kind == "cone":
        bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=18, radius1=0.5, radius2=0.02, depth=1.0)
    elif kind == "torus":
        bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=20, radius1=0.5, radius2=0.5, depth=0.22)
    else:
        bmesh.ops.create_cube(bm, size=1.0)
    bm.to_mesh(mesh)
    bm.free()

    if smooth and kind in ("sphere", "cylinder", "cone", "torus"):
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

    custom_env = manifest.get("customEnvironment") or {}
    if custom_env.get("floorColor"):
        palette = (str(custom_env["floorColor"]), str(custom_env.get("accentColor") or palette[1]), float(custom_env.get("floorRoughness", palette[2])))

    mat = bpy.data.materials.new("TerrainMaterial")
    mat.use_nodes = True
    nt = mat.node_tree
    nodes = nt.nodes
    links = nt.links
    bsdf = nodes.get("Principled BSDF")
    tex_coord = nodes.new("ShaderNodeTexCoord")
    noise = nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 4.5
    noise.inputs["Detail"].default_value = 2.5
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


def build_procedural_model_parts(model_spec, col, root, animated_parts):
    parts = model_spec.get("parts") or []
    for p_idx, p in enumerate(parts):
        shape = str(p.get("shape", "box") or "box").lower()
        mat_name = f"Proc_{model_spec.get('id', 'm')}_{p_idx}"
        color = str(p.get("color", "#8b7355"))
        emissive = p.get("emissive")
        mat = make_material(
            mat_name,
            color=color,
            roughness=float(p.get("roughness", 0.6)),
            metallic=float(p.get("metalness", 0.0)),
            emission=emissive,
            emission_strength=3.5 if emissive else 0.0,
        )
        pos = p.get("pos") or [0.0, 0.0, 0.0]
        size = p.get("size") or [1.0, 1.0, 1.0]
        rot = p.get("rot") or [0.0, 0.0, 0.0]
        b_loc = (float(pos[0]), -float(pos[2]), float(pos[1]))
        b_scale = (max(0.02, float(size[0])), max(0.02, float(size[2])), max(0.02, float(size[1])))
        b_rot = (float(rot[0]), -float(rot[2]), float(rot[1]))
        part_obj = add_primitive(
            shape,
            f"{model_spec.get('id', 'model')}_part_{p_idx}",
            location=b_loc,
            scale=b_scale,
            rotation=b_rot,
            material=mat,
            collection=col,
            parent=root,
            smooth=shape in ("sphere", "cylinder", "cone", "torus"),
        )
        motion = p.get("motion") or {}
        if motion and motion.get("kind") and motion.get("kind") != "none":
            animated_parts.append({
                "obj": part_obj,
                "base_loc": Vector(b_loc),
                "base_rot": Vector(b_rot),
                "kind": str(motion.get("kind")),
                "axis": str(motion.get("axis", "z")).lower(),
                "speed": float(motion.get("speed", 1.0)),
                "amp": float(motion.get("amp", 0.15)),
            })


def build_custom_environment(manifest, col, animated_parts):
    ce = manifest.get("customEnvironment")
    if not ce or not isinstance(ce, dict):
        return
    floor_mat = make_material("CustomEnvFloor", str(ce.get("floorColor", "#7a6f5d")), roughness=float(ce.get("floorRoughness", 0.72)))
    wall_mat = make_material("CustomEnvWall", str(ce.get("wallColor", "#d6cbb8")), roughness=0.78)
    bounds = ce.get("bounds") or {}
    if bounds:
        min_x = float(bounds.get("minX", -16.0))
        max_x = float(bounds.get("maxX", 16.0))
        min_z = float(bounds.get("minZ", -20.0))
        max_z = float(bounds.get("maxZ", 20.0))
        h = float(ce.get("wallHeight", 4.5))
        cx = (min_x + max_x) * 0.5
        cz = (min_z + max_z) * 0.5
        w = max(4.0, max_x - min_x)
        d = max(4.0, max_z - min_z)
        add_primitive("cube", "CustomFloor", location=(cx, -cz, -0.05), scale=(w + 1.0, d + 1.0, 0.12), material=floor_mat, collection=col, smooth=False)
        if ce.get("enclosed", True):
            add_primitive("cube", "CustomBackWall", location=(cx, -max_z, h * 0.5), scale=(w, 0.45, h), material=wall_mat, collection=col, smooth=False)
            add_primitive("cube", "CustomLeftWall", location=(min_x, -cz, h * 0.5), scale=(0.45, d, h), material=wall_mat, collection=col, smooth=False)
            add_primitive("cube", "CustomRightWall", location=(max_x, -cz, h * 0.5), scale=(0.45, d, h), material=wall_mat, collection=col, smooth=False)
    for idx, prop in enumerate(ce.get("structures") or []):
        root = bpy.data.objects.new(f"CustomStruct_{idx}", None)
        px = float(prop.get("x", 0.0))
        pz = float(prop.get("z", 0.0))
        py = float(prop.get("y", 0.0))
        root.location = Vector((px, -pz, py))
        root.rotation_euler = Euler((0, 0, float(prop.get("rotY", 0.0))), "XYZ")
        sc = float(prop.get("scale", 1.0))
        root.scale = Vector((sc, sc, sc))
        link_to_collection(root, col)
        build_procedural_model_parts(prop, col, root, animated_parts)


def build_scene_objects(manifest, col, animated_parts):
    placed_keys = set()
    wood_mat = make_material("PropWood", "#6b4728", roughness=0.72)
    iron_mat = make_material("PropIron", "#30343b", roughness=0.38, metallic=0.82)
    brass_mat = make_material("PropBrass", "#c49b3e", roughness=0.30, metallic=0.88)
    stone_mat = make_material("PropStone", "#847f77", roughness=0.80)
    cloth_mat = make_material("PropSail", "#ede4cf", roughness=0.85)
    leaf_mat = make_material("PropLeaves", "#3f6d34", roughness=0.78)
    paper_mat = make_material("PropPaper", "#f3ead4", roughness=0.85)
    glow_mat = make_material("PropLanternGlow", "#ffd88a", roughness=0.2, emission="#ffad42", emission_strength=6.0)

    proc_by_id = {}
    for m in (manifest.get("proceduralModels") or []):
        if m and m.get("id"):
            proc_by_id[str(m["id"])] = m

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

            custom_model = proc_by_id.get(str(obj_spec.get("modelId") or "")) or proc_by_id.get(kind)
            if custom_model and custom_model.get("parts"):
                build_procedural_model_parts(custom_model, col, root, animated_parts)
                continue

            if kind in ("tree", "palm"):
                add_primitive("cylinder", f"Trunk_{len(placed_keys)}", location=(0, 0, 1.8), scale=(0.45, 0.45, 3.6), material=wood_mat, collection=col, parent=root)
                crown = add_primitive("sphere", f"Crown_{len(placed_keys)}", location=(0, 0, 3.9), scale=(2.5, 2.5, 2.1), material=leaf_mat, collection=col, parent=root)
                animated_parts.append({"obj": crown, "base_loc": Vector((0, 0, 3.9)), "base_rot": Vector((0, 0, 0)), "kind": "wave", "axis": "y", "speed": 1.4, "amp": 0.06})
            elif kind in ("warship", "boat"):
                hull_scale = (4.2, 13.0, 2.0) if kind == "warship" else (2.0, 5.2, 1.0)
                add_primitive("cube", f"Hull_{len(placed_keys)}", location=(0, 0, 0.9), scale=hull_scale, material=wood_mat, collection=col, parent=root, smooth=False)
                if kind == "warship":
                    add_primitive("cylinder", f"Mast_{len(placed_keys)}", location=(0, 0.5, 5.5), scale=(0.28, 0.28, 8.2), material=wood_mat, collection=col, parent=root)
                    sail = add_primitive("cube", f"Sail_{len(placed_keys)}", location=(0, 0.2, 5.8), scale=(4.8, 0.14, 4.2), material=cloth_mat, collection=col, parent=root, smooth=False)
                    animated_parts.append({"obj": sail, "base_loc": Vector((0, 0.2, 5.8)), "base_rot": Vector((0, 0, 0)), "kind": "wave", "axis": "z", "speed": 1.6, "amp": 0.05})
                animated_parts.append({"obj": root, "base_loc": root.location.copy(), "base_rot": Vector((0, 0, rot_y)), "kind": "bob", "axis": "z", "speed": 1.8, "amp": 0.08})
            elif kind in ("car", "truck", "wagon", "cart", "train", "vehicle", "sheriff_cruiser"):
                cab_col = "#1e293b" if kind == "sheriff_cruiser" else "#b91c1c"
                body_mat = make_material(f"VehBody_{len(placed_keys)}", cab_col, roughness=0.35, metallic=0.3)
                add_primitive("cube", f"Chassis_{len(placed_keys)}", location=(0, 0, 0.65), scale=(1.9, 4.4, 0.68), material=body_mat, collection=col, parent=root, smooth=False)
                add_primitive("cube", f"Cabin_{len(placed_keys)}", location=(0, -0.15, 1.25), scale=(1.65, 2.2, 0.65), material=body_mat, collection=col, parent=root, smooth=False)
                for wx in (-0.98, 0.98):
                    for wy in (-1.35, 1.35):
                        wheel = add_primitive("cylinder", f"Wheel_{len(placed_keys)}_{wx}_{wy}", location=(wx, wy, 0.36), scale=(0.72, 0.72, 0.26), rotation=(0, math.pi * 0.5, 0), material=iron_mat, collection=col, parent=root)
                        animated_parts.append({"obj": wheel, "base_loc": Vector((wx, wy, 0.36)), "base_rot": Vector((0, math.pi * 0.5, 0)), "kind": "spin", "axis": "x", "speed": 3.2, "amp": 1.0})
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
                banner = add_primitive("cube", f"Banner_{len(placed_keys)}", location=(0.75, 0, 3.8), scale=(1.5, 0.06, 0.95), material=make_material(f"Flag_{len(placed_keys)}", "#b91c1c", roughness=0.7), collection=col, parent=root, smooth=False)
                animated_parts.append({"obj": banner, "base_loc": Vector((0.75, 0, 3.8)), "base_rot": Vector((0, 0, 0)), "kind": "wave", "axis": "z", "speed": 3.0, "amp": 0.12})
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


def resolve_character_sprite_image(aid, outfit, manifest, sprite_dir):
    import base64
    sheets_map = manifest.get("spriteSheets") or {}
    base_cid = aid.rsplit("_", 1)[0] if "_" in aid else aid
    sheet_entry = sheets_map.get(aid) or sheets_map.get(base_cid)

    candidate_names = [
        f"{aid}_sheet.png",
        f"{base_cid}_sheet.png",
    ]
    if isinstance(sheet_entry, dict) and sheet_entry.get("fileName"):
        candidate_names.insert(0, str(sheet_entry["fileName"]))

    os.makedirs(sprite_dir, exist_ok=True)
    for fname in candidate_names:
        full_p = os.path.join(sprite_dir, fname)
        if os.path.isfile(full_p):
            return bpy.data.images.load(full_p, check_existing=True)

    if isinstance(sheet_entry, dict) and sheet_entry.get("pngBase64"):
        raw = base64.b64decode(sheet_entry["pngBase64"])
        fname = str(sheet_entry.get("fileName") or f"{base_cid}_sheet.png")
        dest_p = os.path.join(sprite_dir, fname)
        with open(dest_p, "wb") as f:
            f.write(raw)
        return bpy.data.images.load(dest_p, check_existing=True)

    img_w = SPRITE_COLS * 64
    img_h = SPRITE_ROWS * 96
    img_name = f"Fallback2DSprite_{base_cid}"
    existing = bpy.data.images.get(img_name)
    if existing:
        return existing
    img = bpy.data.images.new(img_name, width=img_w, height=img_h, alpha=True)
    coat_rgba = hex_to_rgba(outfit.get("coat") or outfit.get("top") or outfit.get("shirt") or "#3b5998", 1.0)
    skin_rgba = hex_to_rgba(outfit.get("skin") or "#e6b89c", 1.0)
    pixels = [0.0] * (img_w * img_h * 4)
    for py in range(img_h):
        cy = (py % 96) / 96.0
        for px in range(img_w):
            cx = ((px % 64) / 64.0) - 0.5
            idx = (py * img_w + px) * 4
            if 0.62 <= cy <= 0.88 and abs(cx) <= 0.18:
                col_t = skin_rgba
            elif 0.14 <= cy < 0.62 and abs(cx) <= 0.24:
                col_t = coat_rgba
            else:
                col_t = (0.0, 0.0, 0.0, 0.0)
            pixels[idx : idx + 4] = col_t
    img.pixels.foreach_set(pixels)
    img.pack()
    return img


def create_2d_sprite_actor(aid, outfit, manifest, sprite_dir, col):
    """Creates a strictly 2D camera-facing sprite plane with UV atlas animation & alpha shadows."""
    species = str(outfit.get("species") or "human").lower()
    build = str(outfit.get("build") or "adult").lower()

    root = bpy.data.objects.new(f"SpriteActorRoot_{aid}", None)
    link_to_collection(root, col)

    card_h = 1.86
    card_w = card_h * (256.0 / 384.0)
    z_bot = -0.04
    z_top = card_h + z_bot

    mesh = bpy.data.meshes.new(f"{aid}_SpriteQuad")
    verts = [
        (-card_w * 0.5, 0.0, z_bot),
        (card_w * 0.5, 0.0, z_bot),
        (card_w * 0.5, 0.0, z_top),
        (-card_w * 0.5, 0.0, z_top),
    ]
    mesh.from_pydata(verts, [], [(0, 1, 2, 3)])
    uv_layer = mesh.uv_layers.new(name="UVMap")
    uvs = [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)]
    for loop_idx, uv in enumerate(uvs):
        uv_layer.data[loop_idx].uv = uv
    mesh.update()

    card_obj = bpy.data.objects.new(f"{aid}_SpriteCard", mesh)
    link_to_collection(card_obj, col)
    card_obj.parent = root
    if hasattr(card_obj, "visible_shadow"):
        card_obj.visible_shadow = True

    mat = bpy.data.materials.new(name=f"{aid}_SpriteMat")
    mat.use_nodes = True
    if hasattr(mat, "blend_method"):
        mat.blend_method = "CLIP"
    if hasattr(mat, "alpha_threshold"):
        mat.alpha_threshold = 0.25
    if hasattr(mat, "shadow_method"):
        mat.shadow_method = "CLIP"
    if hasattr(mat, "use_backface_culling"):
        mat.use_backface_culling = False

    nt = mat.node_tree
    nt.nodes.clear()
    out_node = nt.nodes.new("ShaderNodeOutputMaterial")
    mix_node = nt.nodes.new("ShaderNodeMixShader")
    trans_node = nt.nodes.new("ShaderNodeBsdfTransparent")
    bsdf_node = nt.nodes.new("ShaderNodeBsdfPrincipled")
    set_bsdf_input(bsdf_node, ["Roughness"], 0.85)
    set_bsdf_input(bsdf_node, ["Specular IOR Level", "Specular"], 0.05)

    tex_coord = nt.nodes.new("ShaderNodeTexCoord")
    mapping = nt.nodes.new("ShaderNodeMapping")
    mapping.vector_type = "POINT"
    mapping.inputs["Location"].default_value = (0.0, 1.0 - 1.0 / SPRITE_ROWS, 0.0)
    mapping.inputs["Scale"].default_value = (1.0 / SPRITE_COLS, 1.0 / SPRITE_ROWS, 1.0)

    tex_node = nt.nodes.new("ShaderNodeTexImage")
    tex_node.extension = "CLIP"
    tex_node.image = resolve_character_sprite_image(aid, outfit, manifest, sprite_dir)

    nt.links.new(tex_coord.outputs["UV"], mapping.inputs["Vector"])
    nt.links.new(mapping.outputs["Vector"], tex_node.inputs["Vector"])
    nt.links.new(tex_node.outputs["Color"], bsdf_node.inputs["Base Color"])
    nt.links.new(tex_node.outputs["Alpha"], mix_node.inputs["Fac"])
    nt.links.new(trans_node.outputs["BSDF"], mix_node.inputs[1])
    nt.links.new(bsdf_node.outputs["BSDF"], mix_node.inputs[2])
    nt.links.new(mix_node.outputs["Shader"], out_node.inputs["Surface"])

    card_obj.data.materials.append(mat)

    return {
        "root": root,
        "card": card_obj,
        "mapping": mapping,
        "species": species,
        "build": build,
        "representation": "2d_sprite_only",
    }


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
        "animated_parts": [],
    }


def configure_render_engine(scene, engine_name, samples, width, height, device_pref, tex_spec, manifest=None):
    available = {e.identifier for e in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items}
    req = (engine_name or "EEVEE").upper()
    if req in ("CYCLES",):
        scene.render.engine = "CYCLES"
    else:
        scene.render.engine = "BLENDER_EEVEE_NEXT" if "BLENDER_EEVEE_NEXT" in available else "BLENDER_EEVEE"

    rc = (manifest or {}).get("renderConfig") or {}
    preset = str(rc.get("qualityPreset") or "draft").lower()
    is_high = preset == "high"
    is_draft = preset == "draft"

    scene.render.resolution_x = int(width)
    scene.render.resolution_y = int(height)
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "JPEG"
    scene.render.image_settings.quality = 90
    if hasattr(scene.render, "use_persistent_data"):
        scene.render.use_persistent_data = True

    mb_cfg = (manifest or {}).get("motionBlur") or {}
    if mb_cfg.get("enabled", False):
        if hasattr(scene.render, "use_motion_blur"):
            scene.render.use_motion_blur = True
        if hasattr(scene.render, "motion_blur_shutter"):
            scene.render.motion_blur_shutter = float(mb_cfg.get("shutter", 0.45))
    elif hasattr(scene.render, "use_motion_blur"):
        scene.render.use_motion_blur = False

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
        scene.cycles.adaptive_threshold = 0.035 if is_high else (0.055 if is_draft else 0.045)
        scene.cycles.use_denoising = True
        scene.cycles.max_bounces = 3 if is_high else 2
        scene.cycles.diffuse_bounces = 1
        scene.cycles.glossy_bounces = 1
        if hasattr(scene.cycles, "transmission_bounces"):
            scene.cycles.transmission_bounces = 1
        if hasattr(scene.cycles, "volume_bounces"):
            scene.cycles.volume_bounces = 0
        scene.cycles.transparent_max_bounces = 4
        if hasattr(scene.cycles, "caustics_reflective"):
            scene.cycles.caustics_reflective = False
        if hasattr(scene.cycles, "caustics_refractive"):
            scene.cycles.caustics_refractive = False
        if hasattr(scene.cycles, "sample_clamp_indirect"):
            scene.cycles.sample_clamp_indirect = 3.0

        selected_gpu = False
        selected_backend = ""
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
                            selected_backend = backend
                            break
                    except Exception:
                        continue
            except Exception:
                pass
        if not selected_gpu:
            scene.cycles.device = "CPU"
        try:
            scene.cycles.denoiser = "OPTIX" if selected_backend == "OPTIX" else "OPENIMAGEDENOISE"
        except Exception:
            try:
                scene.cycles.denoiser = "OPENIMAGEDENOISE"
            except Exception:
                pass
    else:
        if hasattr(scene.eevee, "taa_render_samples"):
            taa_n = min(16, int(samples)) if is_draft else int(samples)
            scene.eevee.taa_render_samples = max(4, taa_n)
        if hasattr(scene.eevee, "use_raytracing"):
            scene.eevee.use_raytracing = bool(is_high)
        if hasattr(scene.eevee, "use_gtao"):
            scene.eevee.use_gtao = not is_draft
        if hasattr(scene.eevee, "use_shadows"):
            scene.eevee.use_shadows = True
        if hasattr(scene.eevee, "shadow_ray_count"):
            scene.eevee.shadow_ray_count = 2 if is_high else 1
        if hasattr(scene.eevee, "shadow_step_count"):
            scene.eevee.shadow_step_count = 6 if is_high else 4


def _resolve_active_shot(manifest, frame_idx):
    for sh in manifest.get("shots") or []:
        if int(sh.get("startFrame", 0)) <= frame_idx < int(sh.get("endFrame", 0)):
            return sh
    return None


def _clamp_actor_to_obstacles(ax, az, shot, manifest):
    ce = manifest.get("customEnvironment") or {}
    bounds = (shot or {}).get("roomBounds") or ce.get("bounds")
    if isinstance(bounds, dict):
        pad = 0.65
        ax = max(float(bounds.get("minX", -30)) + pad, min(float(bounds.get("maxX", 30)) - pad, ax))
        az = max(float(bounds.get("minZ", -30)) + pad, min(float(bounds.get("maxZ", 160)) - pad, az))
    if shot:
        for obj in (shot.get("sceneObjects") or []):
            kind = str(obj.get("kind", "")).lower()
            if kind in ("document", "newspaper", "crops", "potato_patch"):
                continue
            ox = float(obj.get("x", 0.0))
            oz = float(obj.get("z", 0.0))
            rad = 1.2 * float(obj.get("scale", 1.0)) + 0.45
            dx = ax - ox
            dz = az - oz
            dist_sq = dx * dx + dz * dz
            if 1e-5 < dist_sq < rad * rad:
                dist = math.sqrt(dist_sq)
                ax = ox + (dx / dist) * rad
                az = oz + (dz / dist) * rad
    return ax, az


def apply_frame_state(manifest, rigs, scene_handles, frame_idx):
    frames = manifest["frames"]
    if not frames:
        return
    idx = max(0, min(len(frames) - 1, int(frame_idx)))
    fs = frames[idx]
    tex = (manifest.get("artDirection") or {}).get("texture") or {}
    active_shot = _resolve_active_shot(manifest, idx)
    fps = max(1.0, float(manifest.get("fps", 30)))
    time_sec = idx / fps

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

    # 3. Secondary 3D Prop Physics & Motion (wheels, waves, watercraft bob)
    for part in scene_handles.get("animated_parts") or []:
        obj = part["obj"]
        kind = part["kind"]
        speed = part["speed"]
        amp = part["amp"]
        axis = part["axis"]
        bl = part["base_loc"]
        br = part["base_rot"]
        if kind == "spin":
            delta = time_sec * speed * math.pi
            obj.rotation_euler = Euler((br.x + (delta if axis == "x" else 0.0), br.y + (delta if axis == "y" else 0.0), br.z + (delta if axis == "z" else 0.0)), "XYZ")
        elif kind == "wave":
            delta = math.sin(time_sec * speed * 2.0) * amp
            obj.rotation_euler = Euler((br.x + (delta if axis == "x" else 0.0), br.y + (delta if axis == "y" else 0.0), br.z + (delta if axis == "z" else 0.0)), "XYZ")
        elif kind == "bob":
            dz = math.sin(time_sec * speed * 1.8) * amp
            obj.location = Vector((bl.x, bl.y, bl.z + dz))
            obj.rotation_euler = Euler((math.sin(time_sec * speed) * amp * 0.4, br.y, br.z), "XYZ")

    # 4. Strictly 2D Sprite Characters & Animals (Billboarded UV Atlas Planes)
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
        ax, az_three = _clamp_actor_to_obstacles(float(a_state["pos"][0]), float(a_state["pos"][1]), active_shot, manifest)
        ay_world = float(a_state.get("y", 0.0)) + float(a_state.get("lift", 0.0))
        if mode == "sit":
            ay_world -= 0.18
        elif mode == "fall":
            ay_world += 0.08

        b_pos = Vector((ax, -az_three, ay_world))
        root.location = b_pos
        sc = float(a_state.get("scale", 1.0))
        if rig.get("build") == "kid":
            sc *= 0.80
        root.scale = Vector((sc, sc, sc))

        vx = c_pos.x - b_pos.x
        vy = c_pos.y - b_pos.y
        cam_dist = math.hypot(vx, vy)
        yaw = math.atan2(vx, -vy) if cam_dist > 1e-4 else 0.0
        root.rotation_euler = Euler((0.0, float(a_state.get("roll", 0.0)), yaw), "XYZ")

        dx, dz = a_state.get("dir", [0.0, 1.0])
        fwd_x, fwd_y = float(dx), -float(dz)
        if cam_dist > 1e-4:
            inv_d = 1.0 / cam_dist
            dot_front = fwd_x * (vx * inv_d) + fwd_y * (vy * inv_d)
            dot_right = fwd_x * (-vy * inv_d) + fwd_y * (vx * inv_d)
        else:
            dot_front, dot_right = 1.0, 0.0

        use_side = abs(dot_right) > abs(dot_front) * 0.72 or (mode in ("walk", "run", "march", "stroll", "hammer") and abs(dot_right) > 0.28)
        view = "side" if use_side else "front"
        flip_x = (dot_right < 0.0) if use_side else False

        cell_key = resolve_sprite_cell_key(view, opts)
        col_idx, row_idx = SPRITE_CELLS.get(cell_key, (0, 0))
        mapping = rig["mapping"]
        if flip_x:
            mapping.inputs["Location"].default_value = ((col_idx + 1.0) / SPRITE_COLS, 1.0 - (row_idx + 1.0) / SPRITE_ROWS, 0.0)
            mapping.inputs["Scale"].default_value = (-1.0 / SPRITE_COLS, 1.0 / SPRITE_ROWS, 1.0)
        else:
            mapping.inputs["Location"].default_value = (col_idx / SPRITE_COLS, 1.0 - (row_idx + 1.0) / SPRITE_ROWS, 0.0)
            mapping.inputs["Scale"].default_value = (1.0 / SPRITE_COLS, 1.0 / SPRITE_ROWS, 1.0)

    for aid, rig in rigs.items():
        if aid not in active_ids:
            rig["root"].hide_render = True
            rig["root"].hide_viewport = True

    # 5. FX bursts / smoke / stars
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

    sprite_dir = os.path.abspath(args.sprites_dir) if args.sprites_dir else os.path.join(os.path.dirname(manifest_path), "sprites")

    clear_scene()
    scene = bpy.context.scene

    env_col = get_or_create_collection("01_Environment")
    props_col = get_or_create_collection("02_Props")
    cast_col = get_or_create_collection("03_Cast_2DSprites")
    lights_col = get_or_create_collection("04_LightsAndCamera")

    scene_handles = setup_world_and_lights(manifest, lights_col)
    animated_parts = scene_handles["animated_parts"]

    build_terrain(manifest, env_col)
    build_biome_landmarks(manifest, env_col)
    build_custom_environment(manifest, env_col, animated_parts)
    build_scene_objects(manifest, props_col, animated_parts)

    actor_specs = collect_actor_specs(manifest)
    rigs = {}
    for aid, outfit in actor_specs.items():
        rigs[aid] = create_2d_sprite_actor(aid, outfit, manifest, sprite_dir, cast_col)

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
    configure_render_engine(scene, engine, samples, w, h, device_pref, tex_spec, manifest)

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
        # Remove frame_change_pre handler so scene.frame_set + single apply_frame_state avoids double depsgraph updates
        bpy.app.handlers.frame_change_pre.clear()
        out_dir = os.path.abspath(args.out)
        os.makedirs(out_dir, exist_ok=True)
        f_start = max(0, args.frame_start if args.frame_start >= 0 else 0)
        f_end = min(total_frames - 1, args.frame_end if args.frame_end >= 0 else total_frames - 1)
        total_range = max(1, f_end - f_start + 1)

        raw_step = args.frame_step if args.frame_step > 0 else int(rc.get("frameStep", 1))
        frame_step = 2 if raw_step >= 2 else 1
        sorted_shots = sorted(manifest.get("shots") or [], key=lambda s: int(s.get("startFrame", 0)))
        shot_starts = {int(s.get("startFrame", 0)) for s in sorted_shots}

        def _shot_base(fnum):
            for sh in sorted_shots:
                if int(sh.get("startFrame", 0)) <= fnum < int(sh.get("endFrame", 0)):
                    return int(sh.get("startFrame", 0))
            return f_start

        last_rendered_file = None
        for idx, frame_num in enumerate(range(f_start, f_end + 1)):
            out_file = os.path.join(out_dir, f"f{frame_num:04d}.jpg")
            if args.resume and os.path.isfile(out_file) and os.path.getsize(out_file) > 2000:
                last_rendered_file = out_file
                print(f"STUDIO_PROGRESS {idx + 1}/{total_range} frame={frame_num} resumed=1", flush=True)
                continue

            is_boundary = (frame_num == f_start) or (frame_num in shot_starts)
            should_render = (frame_step == 1) or is_boundary or (last_rendered_file is None) or ((frame_num - _shot_base(frame_num)) % 2 == 0)

            if not should_render and last_rendered_file and os.path.isfile(last_rendered_file):
                shutil.copyfile(last_rendered_file, out_file)
                print(f"STUDIO_PROGRESS {idx + 1}/{total_range} frame={frame_num} stepped=1", flush=True)
                continue

            scene.frame_set(frame_num)
            apply_frame_state(manifest, rigs, scene_handles, frame_num)
            scene.render.filepath = out_file
            bpy.ops.render.render(write_still=True)
            last_rendered_file = out_file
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
            sprites_dir = os.path.join(tmpdir, "sprites")
            os.makedirs(frames_dir, exist_ok=True)
            os.makedirs(sprites_dir, exist_ok=True)

            with open(builder_py, "w", encoding="utf-8") as f:
                f.write(SCENE_BUILDER_SOURCE)

            manifest = api_request(args.server, args.token, "GET", f"/api/blender/worker/jobs/{job_id}/manifest", timeout=120, cookie=args.cookie)
            with open(manifest_json, "w", encoding="utf-8") as f:
                json.dump(manifest, f)

            total_frames = len(manifest.get("frames", []))
            frame_step = 2 if int((manifest.get("renderConfig") or {}).get("frameStep", 1)) >= 2 else 1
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
                "--sprites-dir",
                sprites_dir,
                "--render",
                "--resume",
                "--engine",
                str(job.get("engine", "EEVEE")),
                "--samples",
                str(job.get("samples", 32)),
                "--device",
                str(job.get("device", "auto")),
                "--frame-step",
                str(frame_step),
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
  - scene_manifest.json    Full frame-by-frame camera, 2D character sprite, lighting, and terrain data
  - build_in_blender.py    Reconstructs the animated 3D environment & 2D sprite cast in Blender (Cycles / EEVEE)
  - sprites/               Baked 2D character sprite sheets mapped cleanly onto camera-facing billboard cards
  - subtitles.srt          Synchronized narration & dialogue subtitles
  - timings.json           Word-level synchronization timings (if available)
  - script.txt             Source story & narration script
  - audio/master.wav       Mastered -14 LUFS voiceover + music + SFX (if generated)

Option A — Inspect & Tweak in Blender GUI:
  1. Open Blender 3.4+ / 4.x -> Scripting tab -> Open "build_in_blender.py" -> Run Script
     (Or launch from terminal: blender --python build_in_blender.py)
  2. Scrub the timeline or adjust Cycles lighting/materials as desired.

Option B — Headless Fast Render (EEVEE / Cycles GPU with On-2s Stepping):
  macOS:
    /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python build_in_blender.py -- --manifest scene_manifest.json --out frames --render --engine EEVEE --samples 32 --frame-step 2 --width ${w} --height ${h}
  Windows (PowerShell):
    & "C:\\Program Files\\Blender Foundation\\Blender 4.2\\blender.exe" -b --factory-startup --python build_in_blender.py -- --manifest scene_manifest.json --out frames --render --engine EEVEE --samples 32 --frame-step 2 --width ${w} --height ${h}
  Linux:
    blender -b --factory-startup --python build_in_blender.py -- --manifest scene_manifest.json --out frames --render --engine EEVEE --samples 32 --frame-step 2 --width ${w} --height ${h}

(For full 30 fps 1:1 Cycles rendering, pass --engine CYCLES --samples 48 --frame-step 1.)

Then zip the rendered "frames/" folder (or encode an MP4) and upload it in Stage 6 ("Import Blender Render") to auto-mux audio and publish your final Short.
`;
}
