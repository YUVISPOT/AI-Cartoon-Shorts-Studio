#!/usr/bin/env python3
"""
AI Cartoon Shorts Studio - Automatic Local Blender Python Bridge
================================================================
Lightweight HTTP bridge bound exclusively to 127.0.0.1 that connects
AI Cartoon Shorts Studio directly to the user's locally installed Blender
(e.g. Steam Blender 5.3.0 on Windows 11 with NVIDIA RTX 2050 / 8 GB RAM).

Features:
  - Python 3 standard library only (zero pip installs required)
  - Strict loopback binding (127.0.0.1 only)
  - 6-character pairing code -> SHA-256 hashed Bearer token
  - Origin / CORS + Private Network Access validation
  - Automatic Steam & standard Blender executable detection + GPU/RAM probe
  - Sandboxed per-job work directories & memory-safe cleanup
  - Background rendering with shot-level progress, reliable ETA, cancel, & batched ZIP frames
"""

import argparse
import ctypes
import glob
import hashlib
import hmac
import io
import json
import os
import platform
import secrets
import shutil
import signal
import subprocess
import sys
import threading
import time
import urllib.parse
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

BRIDGE_VERSION = "1.0.0"
DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 17420
DEFAULT_WORK_ROOT = os.path.join(os.path.expanduser("~"), ".ai-cartoon-shorts-bridge")

STEAM_WINDOWS_BLENDER = r"C:\Program Files (x86)\Steam\steamapps\common\Blender\blender.exe"

ALLOWED_ENGINES = {"EEVEE", "CYCLES"}
ALLOWED_DEVICES = {"auto", "gpu", "cpu"}
ALLOWED_PRESETS = {"draft", "balanced", "high"}
ALLOWED_RESOLUTIONS = {
    "1080x1920": (1080, 1920),
    "720x1280": (720, 1280),
    "1280x720": (1280, 720),
    "540x960": (540, 960),
}

PRESET_DEFAULTS = {
    "draft": {"EEVEE": (16, "540x960"), "CYCLES": (24, "540x960")},
    "balanced": {"EEVEE": (32, "720x1280"), "CYCLES": (48, "720x1280")},
    "high": {"EEVEE": (64, "1080x1920"), "CYCLES": (96, "1080x1920")},
}


# ---------------------------------------------------------------------------
# Embedded Blender Scene Builder (runs inside Blender via --python)
# ---------------------------------------------------------------------------

SCENE_BUILDER_SOURCE = r'''#!/usr/bin/env python3
"""
AI Cartoon Shorts Studio - High-Quality Blender Scene Builder & Renderer
Compatible with Blender 3.3+ through 5.x (EEVEE / Cycles GPU+CPU).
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
        add_primitive("cube", "WaterPlane", location=(0, -water_z_center, water_y - 0.1), scale=(240, 240, 0.2), material=water_mat, collection=col, smooth=False)

    if biome == "bridge_river":
        add_primitive("cube", "BridgeDeck", location=(0, -42, 1.55), scale=(5.4, 24.0, 0.35), material=wood_mat, collection=col, smooth=False)
        for sx in (-2.5, 2.5):
            add_primitive("cube", f"BridgeRail_{sx}", location=(sx, -42, 2.2), scale=(0.22, 24.0, 0.9), material=wood_mat, collection=col, smooth=False)
    elif biome == "town_square":
        add_primitive("cylinder", "FountainBasin", location=(0, -50, 0.45), scale=(5.2, 5.2, 0.8), material=stone_mat, collection=col)
        add_primitive("cylinder", "FountainWater", location=(0, -50, 0.72), scale=(4.5, 4.5, 0.22), material=water_mat, collection=col)
        add_primitive("cylinder", "FountainPillar", location=(0, -50, 1.45), scale=(1.1, 1.1, 1.7), material=stone_mat, collection=col)
        houses = [
            (-16, 38, 6.2, 5.2, 5.6, 0.15), (16, 38, 6.2, 5.2, 5.8, -0.15),
            (-18, 55, 6.4, 5.5, 6.2, 0.08), (18, 55, 6.4, 5.5, 5.4, -0.08),
            (-15, 70, 5.8, 5.0, 5.2, -0.12), (15, 70, 5.8, 5.0, 5.5, 0.12),
        ]
        for idx, (hx, hz, w, d, h, rot) in enumerate(houses):
            by = -hz
            add_primitive("cube", f"TownHouse_{idx}", location=(hx, by, h * 0.5), scale=(w, d, h), rotation=(0, 0, rot), material=wall_mat, collection=col, smooth=False)
            add_primitive("cone", f"TownRoof_{idx}", location=(hx, by, h + 1.25), scale=(w * 1.25, d * 1.25, 2.5), rotation=(0, 0, rot + math.pi * 0.25), material=roof_mat, collection=col, smooth=False)
    elif biome == "mountain_village":
        village_houses = [
            (-12, 54, 5.6, 4.4, 3.1, 1.4), (12, 58, 5.4, 4.3, 3.2, -1.4),
            (-13, 72, 6.0, 4.6, 3.3, 1.5), (13, 79, 5.8, 4.5, 3.1, -1.5),
            (-14, 94, 5.5, 4.2, 3.0, 1.4), (14, 99, 5.7, 4.4, 3.2, -1.4),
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

    rifle = add_primitive("cube", f"{aid}_PropRifle", location=(0, 0.42, -0.50), scale=(0.08, 1.25, 0.10), material=wood_mat, collection=col, parent=arm_r, smooth=False)
    add_primitive("cylinder", f"{aid}_PropRifleBarrel", location=(0, 0.45, 0.06), scale=(0.04, 0.04, 0.9), rotation=(math.pi * 0.5, 0, 0), material=steel_mat, collection=col, parent=rifle)
    rifle.hide_render = True
    rifle.hide_viewport = True
    props["rifle"] = rifle

    sword = add_primitive("cube", f"{aid}_PropSword", location=(0, 0.38, -0.52), scale=(0.04, 0.95, 0.08), material=steel_mat, collection=col, parent=arm_r, smooth=False)
    sword.hide_render = True
    sword.hide_viewport = True
    props["sword"] = sword

    hammer = add_primitive("cylinder", f"{aid}_PropHammer", location=(0, 0.25, -0.52), scale=(0.05, 0.05, 0.65), rotation=(math.pi * 0.5, 0, 0), material=wood_mat, collection=col, parent=arm_r)
    add_primitive("cube", f"{aid}_PropHammerHead", location=(0, 0.28, 0), scale=(0.24, 0.14, 0.14), material=steel_mat, collection=col, parent=hammer, smooth=False)
    hammer.hide_render = True
    hammer.hide_viewport = True
    props["hammer"] = hammer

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

    fx_burst_mat = make_material("FXBurst", "#fde047", roughness=0.25, emission="#f97316", emission_strength=9.0)
    fx_smoke_mat = make_material("FXSmoke", "#d6d3d1", roughness=0.92)
    fx_pool = []
    for i in range(6):
        fx_obj = add_primitive("sphere", f"StudioFX_{i}", location=(0, 0, -200), scale=(1, 1, 1), material=fx_burst_mat if i % 2 == 0 else fx_smoke_mat, collection=col)
        fx_obj.hide_render = True
        fx_obj.hide_viewport = True
        fx_pool.append(fx_obj)

    return {"world_bg": bg, "sun": sun_obj, "fill": fill_obj, "rim": rim_obj, "cam": cam_obj, "fx_pool": fx_pool}


def configure_render_engine(scene, engine_name, samples, width, height, device_pref, tex_spec):
    available = {e.identifier for e in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items}
    req = (engine_name or "EEVEE").upper()
    if req == "CYCLES":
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
            prop_name = str(opts.get("prop") or "").lower()
            if not prop_name and opts.get("rifle"):
                prop_name = "rifle"
            elif not prop_name and opts.get("hammer"):
                prop_name = "hammer"
            elif not prop_name and opts.get("pot"):
                prop_name = "pot"

            arm_r_x = 1.25 if mode == "hammer" else (0.95 if prop_name in ("rifle", "musket", "shotgun", "pistol") else (-swing * 0.8))
            if arm_r_pose in ("up", "wave"):
                arm_r_x = 2.6
            elif arm_r_pose in ("point", "shoot"):
                arm_r_x = 1.45
            elif arm_r_pose == "shoulder":
                arm_r_x = 1.9
            if mode == "hammer":
                k_val = float(opts.get("k", 0.5))
                arm_r_x = 1.9 - k_val * 1.4

            arm_l_x = 2.4 if arm_l_pose in ("up", "wave") else (1.3 if arm_l_pose == "point" else swing * 0.8)
            if "arm_l" in rig:
                rig["arm_l"].rotation_euler = Euler((arm_l_x, 0, 0), "XYZ")
            if "arm_r" in rig:
                rig["arm_r"].rotation_euler = Euler((arm_r_x, 0, 0), "XYZ")

            active_prop = "rifle" if prop_name in ("rifle", "musket", "shotgun", "pistol") else prop_name
            for p_key, p_obj in (rig.get("props") or {}).items():
                show_p = p_key == active_prop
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
'''


# ---------------------------------------------------------------------------
# Hardware & Blender Detection
# ---------------------------------------------------------------------------

def detect_system_ram_gb():
    try:
        if platform.system() == "Windows":
            class MEMORYSTATUSEX(ctypes.Structure):
                _fields_ = [
                    ("dwLength", ctypes.c_ulong),
                    ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong),
                    ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong),
                    ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong),
                    ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
                ]
            stat = MEMORYSTATUSEX()
            stat.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(stat)):
                return round(stat.ullTotalPhys / (1024 ** 3), 1)
        elif os.path.exists("/proc/meminfo"):
            with open("/proc/meminfo", "r", encoding="utf-8") as f:
                for line in f:
                    if line.startswith("MemTotal:"):
                        kb = int(line.split()[1])
                        return round(kb / (1024 ** 2), 1)
        elif platform.system() == "Darwin":
            out = subprocess.check_output(["sysctl", "-n", "hw.memsize"], text=True, timeout=5)
            return round(int(out.strip()) / (1024 ** 3), 1)
    except Exception:
        pass
    return None


def find_blender_executable(explicit_path=""):
    env_override = os.environ.get("STUDIO_BLENDER_BIN", "").strip()
    if explicit_path:
        if os.path.isfile(explicit_path):
            return explicit_path
        raise FileNotFoundError(f"Specified Blender executable not found: {explicit_path}")
    if env_override and os.path.isfile(env_override):
        return env_override

    candidates = []
    system = platform.system()
    if system == "Windows":
        candidates.append(STEAM_WINDOWS_BLENDER)
        for drive in ("C", "D", "E"):
            candidates.append(rf"{drive}:\Program Files (x86)\Steam\steamapps\common\Blender\blender.exe")
            candidates.append(rf"{drive}:\SteamLibrary\steamapps\common\Blender\blender.exe")
        candidates.extend(sorted(glob.glob(r"C:\Program Files\Blender Foundation\Blender*\blender.exe"), reverse=True))
        candidates.extend(sorted(glob.glob(os.path.expanduser(r"~\AppData\Local\Programs\Blender Foundation\Blender*\blender.exe")), reverse=True))
    elif system == "Darwin":
        candidates.extend([
            "/Applications/Blender.app/Contents/MacOS/Blender",
            os.path.expanduser("~/Applications/Blender.app/Contents/MacOS/Blender"),
        ])
    else:
        candidates.extend([
            "/usr/bin/blender",
            "/usr/local/bin/blender",
            "/snap/bin/blender",
        ])

    for c in candidates:
        if os.path.isfile(c):
            return c

    on_path = shutil.which("blender")
    if on_path:
        return on_path
    return None


def probe_blender_hardware(explicit_path=""):
    ram_gb = detect_system_ram_gb()
    cpu_cores = os.cpu_count() or 1
    cpu_model = platform.processor() or os.environ.get("PROCESSOR_IDENTIFIER") or platform.machine()

    blender_bin = None
    try:
        blender_bin = find_blender_executable(explicit_path)
    except FileNotFoundError:
        blender_bin = None

    blender_detected = False
    blender_version = None
    executable_label = None
    gpus = []
    optix_available = False
    cuda_available = False

    if blender_bin:
        executable_label = os.path.basename(blender_bin)
        try:
            v_out = subprocess.check_output([blender_bin, "--version"], text=True, stderr=subprocess.STDOUT, timeout=15)
            lines = [ln.strip() for ln in v_out.splitlines() if ln.strip()]
            blender_version = lines[0] if lines else "Blender"
            blender_detected = True
        except Exception:
            blender_detected = False

        if blender_detected:
            gpu_probe = (
                "import bpy, json\n"
                "devs = []\n"
                "pref = bpy.context.preferences.addons.get('cycles')\n"
                "cp = pref.preferences if pref else None\n"
                "for b in ('OPTIX', 'CUDA', 'HIP', 'ONEAPI', 'METAL'):\n"
                "    try:\n"
                "        if cp:\n"
                "            cp.compute_device_type = b\n"
                "            cp.get_devices()\n"
                "            for d in cp.devices:\n"
                "                if d.type != 'CPU':\n"
                "                    lbl = f'{b}:{d.name}'\n"
                "                    if lbl not in devs:\n"
                "                        devs.append(lbl)\n"
                "    except Exception:\n"
                "        pass\n"
                "print('STUDIO_GPU:' + json.dumps(devs))\n"
            )
            try:
                g_out = subprocess.check_output(
                    [blender_bin, "-b", "--factory-startup", "--python-expr", gpu_probe],
                    text=True,
                    stderr=subprocess.STDOUT,
                    timeout=25,
                )
                for line in g_out.splitlines():
                    if line.startswith("STUDIO_GPU:"):
                        parsed = json.loads(line[len("STUDIO_GPU:"):])
                        if isinstance(parsed, list):
                            gpus = [str(x) for x in parsed if x]
                        break
            except Exception:
                gpus = []

    optix_available = any(g.upper().startswith("OPTIX:") for g in gpus)
    cuda_available = any(g.upper().startswith("CUDA:") for g in gpus)
    gpu_detected = len(gpus) > 0

    recommended_engine = "EEVEE"
    recommended_preset = "draft" if (ram_gb is None or ram_gb <= 10) else "balanced"

    hardware = {
        "blenderDetected": blender_detected,
        "blenderVersion": blender_version,
        "blenderExecutableLabel": executable_label,
        "gpuDetected": gpu_detected,
        "gpus": gpus,
        "optixAvailable": optix_available,
        "cudaAvailable": cuda_available,
        "cpuModel": cpu_model,
        "cpuCores": cpu_cores,
        "ramGb": ram_gb,
        "osPlatform": f"{platform.system()} {platform.release()} ({platform.machine()})",
        "recommendedEngine": recommended_engine,
        "recommendedPreset": recommended_preset,
    }
    return blender_bin, hardware


# ---------------------------------------------------------------------------
# Security, State & Job Orchestration
# ---------------------------------------------------------------------------

def sha256_hex(raw: str) -> str:
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def make_pairing_code() -> str:
    override = os.environ.get("STUDIO_BRIDGE_PAIR_CODE", "").strip()
    if override and len(override) >= 4:
        return override[:12].upper()
    alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    return "".join(secrets.choice(alphabet) for _ in range(6))


def sanitize_id(raw: str, prefix: str = "id") -> str:
    cleaned = "".join(ch if (ch.isalnum() or ch in "-_") else "_" for ch in str(raw or ""))
    cleaned = cleaned.strip("_")[:64]
    return cleaned or f"{prefix}_{int(time.time())}"


def is_allowed_origin(origin: str) -> bool:
    if not origin:
        return True
    try:
        parsed = urllib.parse.urlparse(origin)
    except Exception:
        return False
    if parsed.scheme not in ("http", "https"):
        return False
    host = (parsed.hostname or "").lower()
    if host in ("localhost", "127.0.0.1", "::1"):
        return True
    if parsed.scheme == "https" and (
        host.endswith(".run.app")
        or host.endswith(".aistudio.google.com")
        or host.endswith(".googleusercontent.com")
    ):
        return True
    extra = os.environ.get("STUDIO_BRIDGE_ALLOWED_ORIGINS", "")
    for item in extra.split(","):
        if item.strip() and origin.rstrip("/") == item.strip().rstrip("/"):
            return True
    return False


def resolve_shot_for_frame(shots, frame_idx):
    if not isinstance(shots, list) or not shots:
        return None, None
    for idx, s in enumerate(shots):
        sf = int(s.get("startFrame", 0))
        ef = int(s.get("endFrame", 0))
        if sf <= frame_idx < ef:
            return int(s.get("index", idx)), str(s.get("title") or f"Shot {idx + 1}")
    last = shots[-1]
    return int(last.get("index", len(shots) - 1)), str(last.get("title") or f"Shot {len(shots)}")


class BridgeState:
    def __init__(self, work_root: str, explicit_blender: str = ""):
        self.work_root = os.path.abspath(work_root)
        self.jobs_dir = os.path.join(self.work_root, "work")
        self.logs_dir = os.path.join(self.work_root, "logs")
        self.state_path = os.path.join(self.work_root, "state.json")
        os.makedirs(self.jobs_dir, exist_ok=True)
        os.makedirs(self.logs_dir, exist_ok=True)

        self.lock = threading.RLock()
        self.explicit_blender = explicit_blender
        self.blender_bin, self.hardware = probe_blender_hardware(explicit_blender)
        self.token_hash = None
        self.token_prefix = None
        self.pairing_code = make_pairing_code()
        self.jobs = {}
        self.processes = {}
        self._load()

    def _load(self):
        if os.path.isfile(self.state_path):
            try:
                with open(self.state_path, "r", encoding="utf-8") as f:
                    data = json.load(f)
                th = data.get("tokenHash")
                if isinstance(th, str) and len(th) == 64:
                    self.token_hash = th
                    self.token_prefix = str(data.get("tokenPrefix") or "lbb_****")
            except Exception:
                pass

    def _save(self):
        payload = {
            "tokenHash": self.token_hash,
            "tokenPrefix": self.token_prefix,
            "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        }
        tmp = f"{self.state_path}.tmp.{os.getpid()}"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(payload, f, indent=2)
        os.replace(tmp, self.state_path)

    def refresh_hardware(self):
        b_bin, hw = probe_blender_hardware(self.explicit_blender)
        with self.lock:
            self.blender_bin = b_bin
            self.hardware = hw
            return hw

    def verify_token(self, auth_header: str) -> bool:
        with self.lock:
            if not self.token_hash:
                return False
            if not auth_header:
                return False
            val = auth_header.strip()
            if val.lower().startswith("bearer "):
                val = val[7:].strip()
            if len(val) < 16:
                return False
            presented = sha256_hex(val)
            return hmac.compare_digest(presented, self.token_hash)

    def pair_with_code(self, code: str):
        with self.lock:
            presented = str(code or "").strip().upper()
            if not presented or not hmac.compare_digest(presented, self.pairing_code.upper()):
                return None
            raw_token = f"lbb_{secrets.token_urlsafe(24)}"
            self.token_hash = sha256_hex(raw_token)
            self.token_prefix = raw_token[:10]
            self.pairing_code = make_pairing_code()
            self._save()
            return {
                "ok": True,
                "token": raw_token,
                "tokenPrefix": self.token_prefix,
                "paired": True,
                "hardware": self.hardware,
            }

    def active_job_id(self):
        with self.lock:
            for jid, j in self.jobs.items():
                if j["status"] in ("queued", "preparing", "rendering"):
                    return jid
            return None

    def sanitize_job_dir(self, job_id: str) -> str:
        safe_id = sanitize_id(job_id, "job")
        candidate = os.path.abspath(os.path.join(self.jobs_dir, safe_id))
        if os.path.commonpath([self.jobs_dir, candidate]) != self.jobs_dir:
            raise ValueError("Invalid job directory path")
        return candidate

    def create_job(self, body: dict):
        if not isinstance(body, dict):
            raise ValueError("Job payload must be a JSON object.")
        manifest = body.get("manifest")
        if not isinstance(manifest, dict) or not isinstance(manifest.get("frames"), list) or not manifest["frames"]:
            raise ValueError("manifest.frames must be a non-empty array.")

        engine = str(body.get("engine") or (manifest.get("renderConfig") or {}).get("engine") or "EEVEE").upper()
        if engine not in ALLOWED_ENGINES:
            raise ValueError("engine must be EEVEE or CYCLES.")
        preset = str(body.get("qualityPreset") or "draft").lower()
        if preset not in ALLOWED_PRESETS:
            preset = "draft"
        device = str(body.get("device") or "auto").lower()
        if device not in ALLOWED_DEVICES:
            device = "auto"

        default_samples, default_res = PRESET_DEFAULTS[preset][engine]
        resolution = str(body.get("resolution") or (manifest.get("renderConfig") or {}).get("resolution") or default_res)
        if resolution not in ALLOWED_RESOLUTIONS:
            resolution = default_res
        samples_raw = body.get("samples") or (manifest.get("renderConfig") or {}).get("samples") or default_samples
        try:
            samples = max(8, min(256, int(samples_raw)))
        except Exception:
            samples = default_samples

        project_id = sanitize_id(body.get("projectId") or manifest.get("projectId") or "project", "proj")
        width, height = ALLOWED_RESOLUTIONS[resolution]
        total_frames = len(manifest["frames"])
        shots = manifest.get("shots") if isinstance(manifest.get("shots"), list) else []

        with self.lock:
            if not self.blender_bin:
                self.blender_bin, self.hardware = probe_blender_hardware(self.explicit_blender)
            if not self.blender_bin or not self.hardware.get("blenderDetected"):
                raise RuntimeError(
                    "Blender executable was not detected on this machine. Check Steam or Blender installation path."
                )
            for existing in self.jobs.values():
                if existing["status"] in ("queued", "preparing", "rendering"):
                    raise RuntimeError(f"Another Blender render job ({existing['jobId']}) is already active.")

            job_id = f"lbbj_{int(time.time())}_{secrets.token_hex(3)}"
            job_dir = self.sanitize_job_dir(job_id)
            frames_dir = os.path.join(job_dir, "frames")
            os.makedirs(frames_dir, exist_ok=True)

            manifest_copy = dict(manifest)
            manifest_copy["renderConfig"] = {
                "engine": engine,
                "samples": samples,
                "device": device,
                "resolution": resolution,
            }
            manifest_path = os.path.join(job_dir, "scene_manifest.json")
            builder_path = os.path.join(job_dir, "build_in_blender.py")
            with open(manifest_path, "w", encoding="utf-8") as mf:
                json.dump(manifest_copy, mf)
            with open(builder_path, "w", encoding="utf-8") as bf:
                bf.write(SCENE_BUILDER_SOURCE)

            hw_label = (
                f"{self.hardware['gpus'][0]}"
                if (self.hardware.get("gpuDetected") and device != "cpu" and self.hardware.get("gpus"))
                else f"CPU ({self.hardware.get('cpuCores', 1)} cores)"
            )
            job_state = {
                "jobId": job_id,
                "projectId": project_id,
                "status": "preparing",
                "stageLabel": f"Preparing Blender scene ({engine} · {samples} samples · {resolution})...",
                "engine": engine,
                "qualityPreset": preset,
                "samples": samples,
                "device": device,
                "resolution": resolution,
                "renderedFrames": 0,
                "totalFrames": total_frames,
                "progress": 2,
                "currentShotIndex": 0 if shots else None,
                "currentShotTitle": str(shots[0].get("title")) if shots else None,
                "etaSeconds": None,
                "error": None,
                "hardwareUsed": hw_label,
                "_jobDir": job_dir,
                "_framesDir": frames_dir,
                "_shots": shots,
                "_width": width,
                "_height": height,
                "_cancelRequested": False,
                "_startedAt": time.time(),
            }
            self.jobs[job_id] = job_state

        worker_thread = threading.Thread(
            target=self._run_blender_job,
            args=(job_id, self.blender_bin, builder_path, manifest_path, frames_dir),
            daemon=True,
        )
        worker_thread.start()
        return self.public_job_view(job_id)

    def public_job_view(self, job_id: str):
        with self.lock:
            j = self.jobs.get(job_id)
            if not j:
                return None
            return {k: v for k, v in j.items() if not k.startswith("_")}

    def _run_blender_job(self, job_id: str, blender_bin: str, builder_path: str, manifest_path: str, frames_dir: str):
        with self.lock:
            job = self.jobs[job_id]
            total = job["totalFrames"]
            engine = job["engine"]
            samples = job["samples"]
            device = job["device"]
            width = job["_width"]
            height = job["_height"]
            shots = job["_shots"]

        cmd = [
            blender_bin,
            "-b",
            "--factory-startup",
            "--python",
            builder_path,
            "--",
            "--manifest",
            manifest_path,
            "--out",
            frames_dir,
            "--render",
            "--engine",
            engine,
            "--samples",
            str(samples),
            "--device",
            device,
            "--width",
            str(width),
            "--height",
            str(height),
        ]

        log_path = os.path.join(self.logs_dir, f"{job_id}.log")
        proc = None
        render_started_at = None
        last_error_lines = []

        try:
            proc = subprocess.Popen(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                bufsize=1,
            )
            with self.lock:
                self.processes[job_id] = proc
                if not job["_cancelRequested"]:
                    job["status"] = "rendering"
                    job["stageLabel"] = f"Blender {engine} rendering frame 0 / {total}..."
                    job["progress"] = 5

            render_started_at = time.time()
            with open(log_path, "w", encoding="utf-8") as logf:
                assert proc.stdout is not None
                for raw_line in proc.stdout:
                    logf.write(raw_line)
                    s = raw_line.strip()
                    with self.lock:
                        if job["_cancelRequested"]:
                            break
                    if s.startswith("STUDIO_PROGRESS "):
                        try:
                            parts = s.split()
                            done_str, total_str = parts[1].split("/")
                            done = max(0, min(total, int(done_str)))
                            frame_num = done - 1
                            for tok in parts[2:]:
                                if tok.startswith("frame="):
                                    frame_num = int(tok.split("=", 1)[1])
                            s_idx, s_title = resolve_shot_for_frame(shots, frame_num)
                            elapsed = time.time() - render_started_at
                            eta = None
                            if done >= 2 and elapsed >= 1.0 and done < total:
                                rate = done / elapsed
                                if rate > 0:
                                    eta = max(1, int(round((total - done) / rate)))
                            pct = 5 + int(round((done / max(1, total)) * 90))
                            with self.lock:
                                if not job["_cancelRequested"]:
                                    job["renderedFrames"] = done
                                    job["progress"] = min(95, pct)
                                    job["currentShotIndex"] = s_idx
                                    job["currentShotTitle"] = s_title
                                    job["etaSeconds"] = eta
                                    shot_note = f" · {s_title}" if s_title else ""
                                    job["stageLabel"] = f"Blender {engine} rendering ({done} / {total}){shot_note}..."
                        except Exception:
                            pass
                    elif "Error" in s or "EXCEPTION" in s or "Traceback" in s:
                        last_error_lines.append(s)
                        last_error_lines = last_error_lines[-6:]

            rc = proc.wait()
            with self.lock:
                self.processes.pop(job_id, None)
                if job["_cancelRequested"]:
                    job["status"] = "cancelled"
                    job["stageLabel"] = "Local Blender render cancelled."
                    job["etaSeconds"] = None
                    return

            if rc != 0:
                detail = "; ".join(last_error_lines) if last_error_lines else f"Blender exited with code {rc}"
                raise RuntimeError(detail[:300])

            rendered_files = sorted(f for f in os.listdir(frames_dir) if f.lower().endswith((".jpg", ".jpeg", ".png")))
            if len(rendered_files) < total:
                raise RuntimeError(f"Expected {total} rendered frames, found {len(rendered_files)}.")

            with self.lock:
                job["status"] = "completed"
                job["renderedFrames"] = len(rendered_files)
                job["progress"] = 100
                job["etaSeconds"] = 0
                job["stageLabel"] = f"Rendered {len(rendered_files)} frames in Blender ({engine})."
        except Exception as err:
            with self.lock:
                self.processes.pop(job_id, None)
                if job.get("_cancelRequested"):
                    job["status"] = "cancelled"
                    job["stageLabel"] = "Local Blender render cancelled."
                    job["etaSeconds"] = None
                else:
                    job["status"] = "failed"
                    job["error"] = str(err)[:300]
                    job["stageLabel"] = "Local Blender render failed."
                    job["etaSeconds"] = None

    def cancel_job(self, job_id: str):
        with self.lock:
            job = self.jobs.get(job_id)
            if not job:
                return None
            job["_cancelRequested"] = True
            proc = self.processes.get(job_id)
            if proc and proc.poll() is None:
                try:
                    proc.terminate()
                except Exception:
                    pass
            if job["status"] in ("queued", "preparing", "rendering"):
                job["status"] = "cancelled"
                job["stageLabel"] = "Local Blender render cancelled."
                job["etaSeconds"] = None
        return self.public_job_view(job_id)

    def delete_job(self, job_id: str) -> bool:
        with self.lock:
            job = self.jobs.get(job_id)
            if not job:
                return False
            if job["status"] in ("queued", "preparing", "rendering"):
                self.cancel_job(job_id)
            job_dir = job.get("_jobDir")
            self.jobs.pop(job_id, None)
        if job_dir and os.path.isdir(job_dir):
            shutil.rmtree(job_dir, ignore_errors=True)
        return True

    def list_frame_files(self, job_id: str):
        with self.lock:
            job = self.jobs.get(job_id)
            if not job:
                return None
            frames_dir = job["_framesDir"]
        if not os.path.isdir(frames_dir):
            return []
        files = sorted(f for f in os.listdir(frames_dir) if f.lower().endswith((".jpg", ".jpeg", ".png")))
        return [(fname, os.path.join(frames_dir, fname)) for fname in files]

    def shutdown_tracked_processes(self):
        with self.lock:
            procs = list(self.processes.items())
            for job_id, job in self.jobs.items():
                if job.get("status") in ("queued", "preparing", "rendering"):
                    job["_cancelRequested"] = True
        for job_id, proc in procs:
            if proc and proc.poll() is None:
                try:
                    proc.terminate()
                    proc.wait(timeout=3)
                except Exception:
                    try:
                        proc.kill()
                    except Exception:
                        pass


# ---------------------------------------------------------------------------
# HTTP Handler & Server
# ---------------------------------------------------------------------------

def make_handler(state: BridgeState, port: int):
    class BridgeHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format, *args):
            # Clean concise logs; never log headers or tokens
            pass

        def _origin_allowed(self) -> bool:
            origin = self.headers.get("Origin", "")
            return is_allowed_origin(origin)

        def _send_cors_headers(self):
            origin = self.headers.get("Origin", "")
            if origin and is_allowed_origin(origin):
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
            self.send_header("Access-Control-Allow-Private-Network", "true")
            self.send_header("Cache-Control", "no-store")

        def _send_json(self, status: int, payload: dict):
            raw = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self._send_cors_headers()
            if status >= 400:
                self.close_connection = True
                self.send_header("Connection", "close")
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def _read_json_body(self, max_bytes: int = 128 * 1024 * 1024):
            try:
                length = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                raise ValueError("Invalid Content-Length header")
            if length < 0 or length > max_bytes:
                raise ValueError("Payload exceeds allowed limit")
            if length == 0:
                return {}
            raw = self.rfile.read(length)
            return json.loads(raw.decode("utf-8"))

        def _require_auth(self) -> bool:
            auth = self.headers.get("Authorization", "")
            if not state.verify_token(auth):
                self._send_json(401, {"error": "Bridge not paired or invalid Bearer token."})
                return False
            return True

        def do_OPTIONS(self):
            if not self._origin_allowed():
                self._send_json(403, {"error": "Origin not allowed"})
                return
            self.send_response(204)
            self._send_cors_headers()
            self.send_header("Content-Length", "0")
            self.end_headers()

        def do_GET(self):
            if not self._origin_allowed():
                self._send_json(403, {"error": "Origin not allowed"})
                return
            parsed = urllib.parse.urlparse(self.path)
            path = parsed.path
            qs = urllib.parse.parse_qs(parsed.query)

            if path == "/health":
                if qs.get("refresh") == ["1"]:
                    hw = state.refresh_hardware()
                else:
                    with state.lock:
                        hw = state.hardware
                with state.lock:
                    paired = bool(state.token_hash)
                actual_port = self.server.server_address[1] if getattr(self, "server", None) else port
                self._send_json(200, {
                    "ok": True,
                    "bridgeVersion": BRIDGE_VERSION,
                    "host": DEFAULT_HOST,
                    "port": actual_port,
                    "paired": paired,
                    "requiresPairingCode": True,
                    "hardware": hw,
                    "activeJobId": state.active_job_id(),
                })
                return

            if path == "/status":
                if not self._require_auth():
                    return
                active_id = state.active_job_id()
                with state.lock:
                    hw = state.hardware
                    token_prefix = state.token_prefix
                self._send_json(200, {
                    "ok": True,
                    "paired": True,
                    "tokenPrefix": token_prefix,
                    "hardware": hw,
                    "activeJob": state.public_job_view(active_id) if active_id else None,
                })
                return

            if path.startswith("/jobs/"):
                if not self._require_auth():
                    return
                parts = [p for p in path.split("/") if p]
                if len(parts) == 2:
                    job = state.public_job_view(parts[1])
                    if not job:
                        self._send_json(404, {"error": "Job not found"})
                        return
                    self._send_json(200, job)
                    return

                if len(parts) == 3 and parts[2] == "frames":
                    job_id = parts[1]
                    job = state.public_job_view(job_id)
                    if not job:
                        self._send_json(404, {"error": "Job not found"})
                        return
                    files = state.list_frame_files(job_id) or []
                    fmt = (qs.get("format") or ["zip"])[0].lower()
                    if fmt == "single":
                        try:
                            idx = int((qs.get("frame") or ["0"])[0])
                        except ValueError:
                            self._send_json(400, {"error": "Invalid frame index"})
                            return
                        if idx < 0 or idx >= len(files):
                            self._send_json(404, {"error": "Frame not found"})
                            return
                        _, fpath = files[idx]
                        with open(fpath, "rb") as f:
                            img = f.read()
                        self.send_response(200)
                        self._send_cors_headers()
                        self.send_header("Content-Type", "image/jpeg")
                        self.send_header("Content-Length", str(len(img)))
                        self.end_headers()
                        self.wfile.write(img)
                        return

                    try:
                        start = max(0, int((qs.get("start") or ["0"])[0]))
                        limit = max(1, min(250, int((qs.get("limit") or ["60"])[0])))
                    except ValueError:
                        self._send_json(400, {"error": "Invalid start or limit"})
                        return
                    subset = files[start:start + limit]
                    buf = io.BytesIO()
                    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_STORED) as zf:
                        for fname, fpath in subset:
                            zf.write(fpath, arcname=fname)
                    zip_bytes = buf.getvalue()
                    has_more = "1" if (start + len(subset) < len(files)) else "0"
                    self.send_response(200)
                    self._send_cors_headers()
                    self.send_header("Content-Type", "application/zip")
                    self.send_header("X-Total-Frames", str(len(files)))
                    self.send_header("X-Batch-Count", str(len(subset)))
                    self.send_header("X-Has-More", has_more)
                    self.send_header("Content-Length", str(len(zip_bytes)))
                    self.end_headers()
                    self.wfile.write(zip_bytes)
                    return

            self._send_json(404, {"error": "Endpoint not found"})

        def do_POST(self):
            if not self._origin_allowed():
                self._send_json(403, {"error": "Origin not allowed"})
                return
            path = urllib.parse.urlparse(self.path).path

            if path == "/pair":
                try:
                    body = self._read_json_body(max_bytes=64 * 1024)
                except Exception as e:
                    self._send_json(400, {"error": f"Invalid pairing JSON: {e}"})
                    return
                result = state.pair_with_code(body.get("code", ""))
                if not result:
                    self._send_json(403, {"error": "Invalid pairing code. Check the bridge console output."})
                    return
                print(f"[LocalBridge] Paired new Studio client ({result['tokenPrefix']}...)", flush=True)
                self._send_json(200, result)
                return

            if path == "/jobs":
                if not self._require_auth():
                    return
                try:
                    body = self._read_json_body(max_bytes=128 * 1024 * 1024)
                    job = state.create_job(body)
                    print(f"[LocalBridge] Started job {job['jobId']} ({job['engine']} @ {job['samples']} samples, {job['totalFrames']} frames)", flush=True)
                    self._send_json(202, job)
                except RuntimeError as e:
                    self._send_json(409, {"error": str(e)})
                except Exception as e:
                    self._send_json(400, {"error": str(e)})
                return

            if path.startswith("/jobs/") and path.endswith("/cancel"):
                if not self._require_auth():
                    return
                parts = [p for p in path.split("/") if p]
                if len(parts) == 3:
                    job = state.cancel_job(parts[1])
                    if not job:
                        self._send_json(404, {"error": "Job not found"})
                        return
                    self._send_json(200, {"ok": True, "job": job})
                    return

            self._send_json(404, {"error": "Endpoint not found"})

        def do_DELETE(self):
            if not self._origin_allowed():
                self._send_json(403, {"error": "Origin not allowed"})
                return
            if not self._require_auth():
                return
            path = urllib.parse.urlparse(self.path).path
            parts = [p for p in path.split("/") if p]
            if len(parts) == 2 and parts[0] == "jobs":
                deleted = state.delete_job(parts[1])
                if not deleted:
                    self._send_json(404, {"error": "Job not found"})
                    return
                self._send_json(200, {"ok": True})
                return
            self._send_json(404, {"error": "Endpoint not found"})

    return BridgeHandler


def create_bridge_server(port: int = DEFAULT_PORT, work_root: str = DEFAULT_WORK_ROOT, explicit_blender: str = ""):
    state = BridgeState(work_root=work_root, explicit_blender=explicit_blender)
    handler_cls = make_handler(state, port)
    server = ThreadingHTTPServer((DEFAULT_HOST, port), handler_cls)
    return server, state


def _is_pid_alive(pid: int) -> bool:
    if pid <= 0:
        return False
    if platform.system() == "Windows":
        try:
            PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
            handle = ctypes.windll.kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
            if not handle:
                return False
            try:
                exit_code = ctypes.c_ulong()
                ok = ctypes.windll.kernel32.GetExitCodeProcess(handle, ctypes.byref(exit_code))
                # STILL_ACTIVE == 259
                return bool(ok and exit_code.value == 259)
            finally:
                ctypes.windll.kernel32.CloseHandle(handle)
        except Exception:
            return True
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except Exception:
        return False


def _start_parent_watchdog(server, state):
    raw_pid = os.environ.get("STUDIO_PARENT_PID", "").strip()
    if not raw_pid.isdigit():
        return
    parent_pid = int(raw_pid)
    if parent_pid <= 0:
        return

    def _watch():
        while True:
            time.sleep(1.5)
            if not _is_pid_alive(parent_pid):
                print(f"[LocalBridge] Parent process {parent_pid} exited; shutting down cleanly...", flush=True)
                try:
                    state.shutdown_tracked_processes()
                except Exception:
                    pass
                try:
                    server.shutdown()
                except Exception:
                    pass
                break

    t = threading.Thread(target=_watch, daemon=True)
    t.start()


def main():
    parser = argparse.ArgumentParser(description="AI Cartoon Shorts Studio - Local Blender Bridge (127.0.0.1 only)")
    parser.add_argument("--port", type=int, default=int(os.environ.get("STUDIO_BRIDGE_PORT", DEFAULT_PORT)), help="Loopback port (default 17420)")
    parser.add_argument("--blender", default="", help="Optional explicit path to blender executable")
    parser.add_argument("--work-dir", default=os.environ.get("STUDIO_BRIDGE_STATE_DIR", DEFAULT_WORK_ROOT), help="Bridge state & work folder")
    parser.add_argument("--probe-only", action="store_true", help="Print detected Blender & hardware JSON and exit")
    args = parser.parse_args()

    if args.probe_only:
        b_bin, hw = probe_blender_hardware(args.blender)
        print(json.dumps({"blenderPath": b_bin, "hardware": hw}, indent=2))
        return

    server, state = create_bridge_server(port=args.port, work_root=args.work_dir, explicit_blender=args.blender)
    actual_port = server.server_address[1]
    hw = state.hardware

    def _handle_sig(_signum, _frame):
        threading.Thread(target=lambda: (state.shutdown_tracked_processes(), server.shutdown()), daemon=True).start()

    for sig_name in ("SIGTERM", "SIGINT"):
        sig = getattr(signal, sig_name, None)
        if sig is not None:
            try:
                signal.signal(sig, _handle_sig)
            except Exception:
                pass

    _start_parent_watchdog(server, state)

    print("=" * 64, flush=True)
    print(f" AI Cartoon Shorts Studio - Local Blender Bridge v{BRIDGE_VERSION}", flush=True)
    print("=" * 64, flush=True)
    print(f" Listening URL : http://{DEFAULT_HOST}:{actual_port}", flush=True)
    print(f" Blender       : {hw['blenderVersion'] or 'NOT FOUND'} ({state.blender_bin or 'not detected'})", flush=True)
    print(f" GPU           : {', '.join(hw['gpus']) if hw['gpus'] else 'CPU fallback'}", flush=True)
    print(f" System RAM    : {hw['ramGb']} GB · CPU Cores: {hw['cpuCores']}", flush=True)
    print(f" Pairing Code  : {state.pairing_code}", flush=True)
    print(" (Enter this Pairing Code in Stage 6 -> Blender Bridge Settings)", flush=True)
    print("=" * 64, flush=True)

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n[LocalBridge] Shutting down...", flush=True)
    finally:
        state.shutdown_tracked_processes()
        server.server_close()


if __name__ == "__main__":
    main()
