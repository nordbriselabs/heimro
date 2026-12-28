"""Synthetic sample pictures for the design draft. usage: scenes.py <scale%> <scene>..."""
import math
import os
import random
import sys

import bpy
from mathutils import Vector

HERE = os.path.dirname(os.path.abspath(__file__))


def srgb(h):
    c = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return tuple(x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c) + (1,)


class M:
    """A Principled material with helpers for procedural texture."""

    def __init__(self, color='cccccc', rough=0.6, metal=0.0, **kw):
        self.m = bpy.data.materials.new('m')
        self.m.use_nodes = True
        self.t = self.m.node_tree
        self.p = next(n for n in self.t.nodes if n.type == 'BSDF_PRINCIPLED')
        self.p.inputs['Base Color'].default_value = srgb(color)
        self.p.inputs['Roughness'].default_value = rough
        self.p.inputs['Metallic'].default_value = metal
        for k, v in kw.items():
            self.p.inputs[k.replace('_', ' ')].default_value = v

    def node(self, kind, **inputs):
        n = self.t.nodes.new(kind)
        for k, v in inputs.items():
            n.inputs[k.replace('_', ' ')].default_value = v
        return n

    def link(self, a, b):
        self.t.links.new(a, b)

    def coords(self, scale=(1, 1, 1), rot=(0, 0, 0)):
        c = self.node('ShaderNodeNewGeometry')
        mp = self.node('ShaderNodeMapping', Scale=scale, Rotation=rot)
        self.link(c.outputs['Position'], mp.inputs['Vector'])
        return mp.outputs['Vector']

    def ramp(self, fac, stops):
        r = self.node('ShaderNodeValToRGB')
        el = r.color_ramp.elements
        while len(el) < len(stops):
            el.new(0.5)
        for e, (pos, col) in zip(el, stops):
            e.position = pos
            e.color = srgb(col)
        self.link(fac, r.inputs['Fac'])
        return r.outputs['Color']

    def bump(self, height, strength, dist=0.01):
        b = self.node('ShaderNodeBump', Strength=strength, Distance=dist)
        self.link(height, b.inputs['Height'])
        self.link(b.outputs['Normal'], self.p.inputs['Normal'])
        return self

    def noise_bump(self, scale=60, strength=0.15, dist=0.004):
        n = self.node('ShaderNodeTexNoise', Scale=scale, Detail=6)
        self.link(self.coords(), n.inputs['Vector'])
        return self.bump(n.outputs['Fac'], strength, dist)


def wood(a='b98a5e', b='d6ae80', axis='x', rough=0.45):
    m = M(a, rough)
    s = {'x': (0.9, 14, 14), 'y': (14, 0.9, 14), 'z': (14, 14, 0.9)}[axis]
    n = m.node('ShaderNodeTexNoise', Scale=2.2, Detail=9, Roughness=0.62, Distortion=0.5)
    m.link(m.coords(s), n.inputs['Vector'])
    m.link(m.ramp(n.outputs['Fac'], [(0.3, a), (0.7, b)]), m.p.inputs['Base Color'])
    return m.bump(n.outputs['Fac'], 0.12, 0.003)


def planks():
    m = M('b08d6a', 0.38)
    b = m.node('ShaderNodeTexBrick', Scale=1, Mortar_Size=0.0018, Brick_Width=1.9, Row_Height=0.17, Bias=0)
    b.inputs['Color1'].default_value = srgb('b9946d')
    b.inputs['Color2'].default_value = srgb('cdaa83')
    b.inputs['Mortar'].default_value = srgb('6e543c')
    m.link(m.coords(), b.inputs['Vector'])
    n = m.node('ShaderNodeTexNoise', Scale=3, Detail=9, Distortion=0.6)
    m.link(m.coords((0.8, 12, 1)), n.inputs['Vector'])
    mix = m.node('ShaderNodeMixRGB', Fac=0.55)
    mix.blend_type = 'MULTIPLY'
    m.link(b.outputs['Color'], mix.inputs['Color1'])
    m.link(m.ramp(n.outputs['Fac'], [(0.3, 'b59d88'), (0.7, 'ffffff')]), mix.inputs['Color2'])
    m.link(mix.outputs['Color'], m.p.inputs['Base Color'])
    return m


def brick():
    """Hollow clay blocks in running bond on the plane y = 0, mapped from x and z."""
    m = M('b5674a', 0.92)
    vec = m.coords((1, 1, 1), (math.radians(-90), 0, 0))
    b = m.node('ShaderNodeTexBrick', Scale=1, Mortar_Size=0.006, Mortar_Smooth=0.25, Brick_Width=0.375, Row_Height=0.2, Bias=-0.1)
    b.inputs['Color1'].default_value = srgb('9d6f5c')
    b.inputs['Color2'].default_value = srgb('ae8470')
    b.inputs['Mortar'].default_value = srgb('a59d92')
    m.link(vec, b.inputs['Vector'])
    n = m.node('ShaderNodeTexNoise', Scale=9, Detail=10, Roughness=0.7)
    m.link(vec, n.inputs['Vector'])
    mix = m.node('ShaderNodeMixRGB', Fac=0.75)
    mix.blend_type = 'MULTIPLY'
    m.link(b.outputs['Color'], mix.inputs['Color1'])
    m.link(m.ramp(n.outputs['Fac'], [(0.25, 'a08f86'), (0.62, 'ffffff')]), mix.inputs['Color2'])
    m.link(mix.outputs['Color'], m.p.inputs['Base Color'])
    # Vertical grooves of the blocks, the grain and the joints together.
    w = m.node('ShaderNodeTexWave', Scale=11, Distortion=0.3)
    m.link(vec, w.inputs['Vector'])
    a1 = m.node('ShaderNodeMath')
    a1.operation = 'MULTIPLY_ADD'
    a1.inputs[1].default_value = -3.0
    m.link(b.outputs['Fac'], a1.inputs[0])
    a2 = m.node('ShaderNodeMath')
    a2.operation = 'MULTIPLY_ADD'
    a2.inputs[1].default_value = 0.45
    m.link(w.outputs['Fac'], a2.inputs[0])
    m.link(n.outputs['Fac'], a2.inputs[2])
    m.link(a2.outputs[0], a1.inputs[2])
    return m.bump(a1.outputs[0], 0.8, 0.007)


def concrete(col='9b9891'):
    m = M(col, 0.85)
    n = m.node('ShaderNodeTexNoise', Scale=2.4, Detail=12, Roughness=0.7)
    m.link(m.coords(), n.inputs['Vector'])
    m.link(m.ramp(n.outputs['Fac'], [(0.3, '7d7a74'), (0.7, 'b4b0a8')]), m.p.inputs['Base Color'])
    return m.bump(n.outputs['Fac'], 0.3, 0.02)


def tiles(col1, col2, mortar, w=0.075, h=0.2):
    m = M(col1, 0.12)
    vec = m.coords((1, 1, 1), (math.radians(-90), 0, 0))
    b = m.node('ShaderNodeTexBrick', Scale=1, Mortar_Size=0.002, Brick_Width=w, Row_Height=h)
    b.offset = 0
    for k, v in (('Color1', col1), ('Color2', col2), ('Mortar', mortar)):
        b.inputs[k].default_value = srgb(v)
    m.link(vec, b.inputs['Vector'])
    m.link(b.outputs['Color'], m.p.inputs['Base Color'])
    n = m.node('ShaderNodeTexNoise', Scale=11)
    m.link(vec, n.inputs['Vector'])
    a = m.node('ShaderNodeMath')
    a.operation = 'MULTIPLY_ADD'
    a.inputs[1].default_value = -2
    m.link(b.outputs['Fac'], a.inputs[0])
    m.link(n.outputs['Fac'], a.inputs[2])
    return m.bump(a.outputs[0], 0.35, 0.006)


def fabric(col, scale=260, strength=0.35):
    m = M(col, 0.95, Sheen_Weight=0.35)
    return m.noise_bump(scale, strength, 0.004)


def put(o, mat, smooth=False):
    o.data.materials.append(mat.m)
    if smooth:
        for p in o.data.polygons:
            p.use_smooth = True
    return o


def box(x0, x1, y0, y1, z0, z1, mat, bevel=0.003, seg=3):
    bpy.ops.mesh.primitive_cube_add(size=1, location=((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2))
    o = bpy.context.object
    o.scale = (x1 - x0, y1 - y0, z1 - z0)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    if bevel:
        b = o.modifiers.new('b', 'BEVEL')
        b.width, b.segments = bevel, seg
    return put(o, mat, bevel > 0.02)


def soft(x0, x1, y0, y1, z0, z1, mat, puff=0.05, wrinkle=0.02, rot=None):
    """A cushion: a rounded, slightly lumpy box."""
    o = box(x0, x1, y0, y1, z0, z1, mat, 0)
    b = o.modifiers.new('b', 'BEVEL')
    b.width, b.segments = puff, 4
    s = o.modifiers.new('s', 'SUBSURF')
    s.levels = s.render_levels = 4
    tex = bpy.data.textures.new('c', 'CLOUDS')
    tex.noise_scale = 0.22
    d = o.modifiers.new('d', 'DISPLACE')
    d.texture, d.strength, d.texture_coords = tex, wrinkle, 'GLOBAL'
    if rot:
        o.rotation_euler = rot
    for p in o.data.polygons:
        p.use_smooth = True
    return o


def cyl(x, y, z0, z1, r, mat, verts=64, axis='z'):
    bpy.ops.mesh.primitive_cylinder_add(radius=r, depth=z1 - z0, vertices=verts, location=(x, y, (z0 + z1) / 2))
    o = bpy.context.object
    b = o.modifiers.new('b', 'BEVEL')
    b.width, b.segments, b.limit_method = min(r, z1 - z0) * 0.12, 3, 'ANGLE'
    put(o, mat, True)
    return o


def ball(x, y, z, r, mat, sz=1):
    bpy.ops.mesh.primitive_uv_sphere_add(radius=r, segments=48, ring_count=24, location=(x, y, z))
    bpy.context.object.scale.z = sz
    return put(bpy.context.object, mat, True)


def lathe(x, y, z, profile, mat):
    """Turned pottery from (radius, height) pairs."""
    n = 64
    v = [(x + r * math.cos(a * 2 * math.pi / n), y + r * math.sin(a * 2 * math.pi / n), z + h) for r, h in profile for a in range(n)]
    f = [(i * n + a, i * n + (a + 1) % n, (i + 1) * n + (a + 1) % n, (i + 1) * n + a) for i in range(len(profile) - 1) for a in range(n)]
    me = bpy.data.meshes.new('l')
    me.from_pydata(v, [], f)
    o = bpy.data.objects.new('l', me)
    bpy.context.collection.objects.link(o)
    s = o.modifiers.new('s', 'SUBSURF')
    s.levels = s.render_levels = 2
    return put(o, mat, True)


def tube(points, r, mat, rounded=0.05):
    cu = bpy.data.curves.new('t', 'CURVE')
    cu.dimensions, cu.bevel_depth, cu.bevel_resolution = '3D', r, 6
    pts = [Vector(p) for p in points]
    out = [pts[0]]
    for a, b, c in zip(pts, pts[1:], pts[2:]):
        k = min(rounded, (a - b).length / 2, (c - b).length / 2)
        p, q = b + (a - b).normalized() * k, b + (c - b).normalized() * k
        out += [p.lerp(b, t).lerp(b.lerp(q, t), t) for t in [i / 8 for i in range(9)]]
    out.append(pts[-1])
    s = cu.splines.new('POLY')
    s.points.add(len(out) - 1)
    for sp, p in zip(s.points, out):
        sp.co = (*p, 1)
    o = bpy.data.objects.new('t', cu)
    bpy.context.collection.objects.link(o)
    cu.materials.append(mat.m)


def leaves(x, y, z, n, spread, height, mat, size=0.09, seed=1):
    """A branch-like plant: bent blades around thin stems."""
    rnd = random.Random(seed)
    v, f = [], []
    stem = M('6b5a44', 0.8)
    for _ in range(max(4, n // 14)):
        a, lean = rnd.uniform(0, 6.28), rnd.uniform(0.25, 1) * spread
        top = (x + math.cos(a) * lean, y + math.sin(a) * lean, z + height * rnd.uniform(0.6, 1))
        mid = (x + math.cos(a) * lean * 0.3, y + math.sin(a) * lean * 0.3, z + (top[2] - z) * 0.55)
        tube([(x, y, z), mid, top], 0.0028, stem, 0.2)
        for _ in range(14):
            t = rnd.uniform(0.3, 1)
            b = Vector((x, y, z)).lerp(Vector(mid), min(1, t * 2)) if t < 0.5 else Vector(mid).lerp(Vector(top), t * 2 - 1)
            d = Vector((rnd.uniform(-1, 1), rnd.uniform(-1, 1), rnd.uniform(-0.3, 0.9))).normalized()
            side = d.cross(Vector((rnd.uniform(-0.4, 0.4), rnd.uniform(-0.4, 0.4), 1))).normalized()
            up = side.cross(d)
            L = size * rnd.uniform(0.7, 1.25)
            i = len(v)
            for q, w, h in ((0, 0.02, 0), (0.3, 0.24, 0.05), (0.62, 0.22, 0.05), (1, 0.01, -0.06)):
                c = b + d * L * q + up * L * h
                v += [tuple(c - side * L * w), tuple(c + side * L * w)]
            f += [(i + 2 * k, i + 2 * k + 1, i + 2 * k + 3, i + 2 * k + 2) for k in range(3)]
    me = bpy.data.meshes.new('p')
    me.from_pydata(v, [], f)
    o = bpy.data.objects.new('p', me)
    bpy.context.collection.objects.link(o)
    s = o.modifiers.new('s', 'SUBSURF')
    s.levels = s.render_levels = 1
    put(o, mat, True)


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def camera(loc, look, lens=35, shift=(0, 0)):
    c = bpy.data.cameras.new('c')
    c.lens, c.shift_x, c.shift_y, c.sensor_fit = lens, *shift, 'HORIZONTAL'
    o = bpy.data.objects.new('c', c)
    o.location = loc
    o.rotation_euler = (Vector(look) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
    bpy.context.collection.objects.link(o)
    bpy.context.scene.camera = o


def area(loc, look, size, power, col='ffffff'):
    l = bpy.data.lights.new('a', 'AREA')
    l.shape, l.size, l.size_y, l.energy, l.color = 'RECTANGLE', *size, power, srgb(col)[:3]
    o = bpy.data.objects.new('a', l)
    o.location = loc
    o.rotation_euler = (Vector(look) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
    o.visible_camera = False
    bpy.context.collection.objects.link(o)


def sun(direction, power, col='ffe2bd', angle=1.2):
    l = bpy.data.lights.new('s', 'SUN')
    l.energy, l.angle, l.color = power, math.radians(angle), srgb(col)[:3]
    o = bpy.data.objects.new('s', l)
    o.rotation_euler = Vector(direction).to_track_quat('-Z', 'Y').to_euler()
    bpy.context.collection.objects.link(o)


def world(col, strength):
    w = bpy.data.worlds.new('w')
    bpy.context.scene.world = w
    w.use_nodes = True
    bg = next((n for n in w.node_tree.nodes if n.type == 'BACKGROUND'), None)
    if bg is None:
        bg = w.node_tree.nodes.new('ShaderNodeBackground')
        out = w.node_tree.nodes.new('ShaderNodeOutputWorld')
        w.node_tree.links.new(bg.outputs[0], out.inputs[0])
    bg.inputs[0].default_value, bg.inputs[1].default_value = srgb(col), strength


def shell(back, floor, side='efebe4', left=-2.35, right=2.6, depth=5.2, high=2.6, sunny=True):
    """Back wall at y = 0, floor, ceiling, and a left wall with a window the sun shines through."""
    wall = M(side, 0.9).noise_bump(120, 0.08)
    box(left - 0.2, right + 0.2, 0, 0.2, -0.1, high + 0.1, back, 0)
    box(left - 0.2, right + 0.2, -depth, 0, -0.1, 0, floor, 0)
    box(left - 0.2, right + 0.2, -depth, 0, high, high + 0.1, wall, 0)
    box(right, right + 0.2, -depth, 0, 0, high, wall, 0)
    y0, y1, z0, z1 = -2.7, -0.75, 0.85, 2.25
    box(left - 0.2, left, -depth, y0, 0, high, wall, 0)
    box(left - 0.2, left, y1, 0, 0, high, wall, 0)
    box(left - 0.2, left, y0, y1, 0, z0, wall, 0)
    box(left - 0.2, left, y0, y1, z1, high, wall, 0)
    frame = M('f4f2ee', 0.4)
    ym = (y0 + y1) / 2
    box(left - 0.12, left - 0.06, ym - 0.04, ym + 0.04, z0, z1, frame)
    world('dfe9f5', 0.7)
    area((left - 0.35, ym, 1.6), (0.4, ym + 0.4, 1.0), (1.9, 1.5), 105, 'eef4ff')
    area((0.4, -depth + 0.1, 2.0), (0, 0, 1.1), (3.5, 1.8), 42, 'fff6ea')
    if sunny:
        sun((1.0, 0.62, -0.42), 4.2)


WIDE = False


def wall_camera():
    # Tight view: exactly 2.4 m x 3.0 m of the wall around x = 0.45, z = 1.25, the same in all stages.
    if WIDE:
        camera((0.3, -4.45, 1.2), (0.3, 0, 1.2), 45)
    else:
        camera((0.45, -4.45, 1.25), (0.45, 0, 1.25), 36 * 4.45 / 2.4)


CERAMIC = lambda c='e9e3d8': M(c, 0.45).noise_bump(35, 0.12)
VASE = [(0.0, 0), (0.05, 0), (0.075, 0.05), (0.08, 0.11), (0.05, 0.18), (0.026, 0.21), (0.03, 0.235), (0.022, 0.235), (0.02, 0.2)]
BOWL = [(0, 0.006), (0.05, 0), (0.055, 0.012), (0.12, 0.06), (0.145, 0.1), (0.138, 0.1), (0.11, 0.06), (0.04, 0.022), (0, 0.02)]
CUP = [(0, 0), (0.034, 0), (0.042, 0.02), (0.042, 0.085), (0.038, 0.085), (0.037, 0.02), (0, 0.012)]


def kitchen():
    shell(M('ece6db', 0.88).noise_bump(90, 0.12), planks())
    front, oak = M('5f6b5c', 0.42), wood()
    x0, w = -0.55, 0.66
    for i in range(4):
        a = x0 + i * w
        box(a + 0.002, a + w - 0.002, -0.62, -0.6, 0.1, 0.86, front, 0.002)
        tube([(a + w / 2 - 0.09, -0.62, 0.79), (a + w / 2 - 0.09, -0.65, 0.79), (a + w / 2 + 0.09, -0.65, 0.79), (a + w / 2 + 0.09, -0.62, 0.79)], 0.0055, M('b08a4f', 0.28, 1), 0.012)
    box(x0, 2.6, -0.6, 0, 0.1, 0.87, front, 0)
    box(x0 + 0.03, 2.6, -0.54, 0, 0, 0.1, M('22241f', 0.7), 0)
    box(x0 - 0.02, 2.6, -0.64, 0, 0.87, 0.91, oak, 0.003)
    # Low splashback of the same stone, shelf, tap
    box(x0 - 0.02, 2.6, -0.018, 0, 0.91, 1.36, tiles('dcd5c7', 'e7e1d5', 'c9c2b4', 0.065, 0.225), 0)
    box(x0 + 0.12, 2.3, -0.24, 0, 1.62, 1.655, oak, 0.003)
    brass = M('b9935a', 0.25, 1)
    cyl(0.95, -0.14, 0.91, 0.925, 0.028, brass)
    tube([(0.95, -0.14, 0.92), (0.95, -0.14, 1.24), (0.95, -0.36, 1.24), (0.95, -0.36, 1.16)], 0.011, brass, 0.1)
    box(0.68, 1.22, -0.52, -0.2, 0.905, 0.913, M('2b2d2c', 0.3), 0.004)
    # Things on shelf and worktop
    for i, c in enumerate(('e9e3d8', 'cfc3b0', 'e9e3d8')):
        for k in range(2 + i % 2):
            lathe(0.95 + i * 0.13, -0.12, 1.655 + k * 0.05, CUP, CERAMIC(c))
    lathe(-0.22, -0.12, 1.655, VASE, CERAMIC('8d9a8a'))
    lathe(0.12, -0.12, 1.655, BOWL, CERAMIC('d9cdb9'))
    lathe(0.12, -0.12, 1.69, BOWL, CERAMIC('efe9de'))
    for i in range(6):
        h = random.Random(i).uniform(0.19, 0.27)
        a = 1.55 + i * 0.045
        box(a, a + 0.038, -0.2, -0.03, 1.655, 1.655 + h, M(['b9a58b', 'e8e0d2', '5f6b5c', 'c98f6b', 'ddd3c2', '7a6a58'][i], 0.8), 0.003)
    lathe(-0.12, -0.3, 0.91, [(r * 1.25, h * 1.35) for r, h in VASE], CERAMIC('ded5c5'))
    leaves(-0.12, -0.3, 1.2, 90, 0.3, 0.5, M('66785a', 0.6), 0.085, 4)
    lathe(1.75, -0.32, 0.91, BOWL, CERAMIC('c7a98a'))
    for dx, dy in ((0, 0.03), (0.055, -0.03), (-0.055, -0.02), (0.01, -0.06)):
        ball(1.75 + dx, -0.32 + dy, 0.985, 0.037, M('d9b24a', 0.5).noise_bump(150, 0.2), 0.95)
    o = box(1.36, 1.62, -0.05, -0.03, 0.91, 1.27, wood('9a6b45', 'b98658', 'z'), 0.012)
    o.rotation_euler.x = math.radians(-6)
    for x in (0.35, 1.7):
        box(x - 0.04, x + 0.04, -0.028, -0.018, 1.06, 1.14, M('faf8f4', 0.35), 0.002)
        d = cyl(x, 0, 0, 0.004, 0.021, M('cfcac0', 0.4))
        d.rotation_euler.x = math.radians(90)
        d.location = (x, -0.029, 1.1)
    # Socket exactly where the conduit ends in the picture before plastering
    box(-0.86, -0.78, -0.008, 0, 1.06, 1.14, M('faf8f4', 0.35), 0.002)
    cyl_o = cyl(-0.82, -0.008, 1.09, 1.095, 0.02, M('dedad2', 0.4))
    cyl_o.rotation_euler.x = math.radians(90)
    cyl_o.location = (-0.82, -0.009, 1.10)
    # Pendant and a stool
    lathe(-1.35, -0.75, 1.72, [(0.19, 0), (0.185, 0.03), (0.14, 0.13), (0.05, 0.2), (0.02, 0.23), (0.015, 0.23)], M('e4ddd0', 0.7))
    tube([(-1.35, -0.75, 1.93), (-1.35, -0.75, 2.6)], 0.003, M('222222', 0.6))
    cyl(-1.35, -0.75, 0.42, 0.46, 0.17, oak)
    for a in range(3):
        c, s = math.cos(a * 2.1 + 0.5), math.sin(a * 2.1 + 0.5)
        tube([(-1.35 + c * 0.11, -0.75 + s * 0.11, 0.43), (-1.35 + c * 0.18, -0.75 + s * 0.18, 0)], 0.013, oak)
    wall_camera()


def site(services):
    shell(brick(), concrete(), 'b9b4ab')
    grey, copper = M('54585b', 0.6), M('b8714a', 0.3, 1)
    if services:
        plaster = M('cfc9be', 0.95).noise_bump(40, 0.6, 0.01)
        tube([(-0.82, -0.012, 2.6), (-0.82, -0.012, 1.1)], 0.014, grey)
        tube([(-0.82, -0.012, 2.25), (1.7, -0.012, 2.25), (1.7, -0.012, 1.12)], 0.014, grey, 0.12)
        tube([(-0.79, -0.012, 2.6), (-0.79, -0.012, 2.21), (0.35, -0.012, 2.21), (0.35, -0.012, 1.12)], 0.014, grey, 0.12)
        for x in (-0.82, 0.35, 1.7):
            o = cyl(x, 0, 0, 0.03, 0.04, M('e0702a', 0.5))
            o.rotation_euler.x = math.radians(90)
            o.location = (x, -0.012, 1.1)
            o = cyl(x, 0, 0, 0.004, 0.033, M('8a3c10', 0.7))
            o.rotation_euler.x = math.radians(90)
            o.location = (x, -0.0285, 1.1)
        for x, z in ((-0.82, 1.7), (-0.8, 2.4), (0.35, 1.6), (1.0, 2.25), (1.7, 1.65), (-0.2, 2.22)):
            ball(x, -0.004, z, 0.05, plaster, 0.75).scale.y = 0.35
        for x in (0.88, 1.03):
            tube([(x, -0.03, 0), (x, -0.03, 0.62)], 0.0135, copper)
            o = cyl(x, 0, 0, 0.05, 0.02, M('c9a15a', 0.25, 1))
            o.rotation_euler.x = math.radians(90)
            o.location = (x, -0.045, 0.63)
            box(x - 0.03, x + 0.03, -0.02, 0, 0.3, 0.33, M('30302f', 0.5))
        tube([(1.3, -0.055, 0), (1.3, -0.055, 0.42), (1.3, -0.16, 0.48)], 0.05, M('8d9092', 0.45), 0.06)
    else:
        lumber = wood('c39a66', 'dfbd8a', 'z', 0.8)
        for i, (x, l) in enumerate(((1.5, 2.1), (1.68, 2.25), (1.86, 1.9))):
            o = box(x, x + 0.14, -0.4, -0.36, 0.02, l, lumber, 0.002)
            o.rotation_euler = (math.radians(-9), math.radians(-2 + i), 0)
        for i in range(3):
            for k in range(2 - (i > 1)):
                box(-1.9 + k * 0.39, -1.53 + k * 0.39, -0.75, -0.5, i * 0.205, 0.2 + i * 0.205, M(['b96a4b', 'c47656', 'bb6e4e'][i], 0.95).noise_bump(50, 0.5, 0.01), 0.004)
        lathe(0.2, -0.6, 0, [(0, 0), (0.12, 0), (0.155, 0.27), (0.165, 0.27), (0.165, 0.29), (0.15, 0.29), (0.115, 0.02), (0, 0.02)], M('23262a', 0.5))
    wall_camera()


def living():
    shell(M('d9d2c5', 0.9).noise_bump(90, 0.1), planks(), depth=6)
    c, c2 = fabric('d8cfbf'), fabric('a9826a')
    soft(-1.55, 1.15, -1.2, -0.25, 0.1, 0.34, c, 0.05, 0.004)
    for i in range(2):
        a = -1.32 + i * 1.12
        soft(a, a + 1.12, -1.22, -0.45, 0.33, 0.52, c, 0.08, 0.02)
        soft(a, a + 1.12, -0.56, -0.28, 0.46, 0.92, c, 0.11, 0.03, (math.radians(-8), 0, 0))
    soft(-1.58, -1.34, -1.2, -0.25, 0.12, 0.66, c, 0.09, 0.01)
    soft(0.92, 1.16, -1.2, -0.25, 0.12, 0.66, c, 0.09, 0.01)
    soft(-1.22, -0.76, -0.75, -0.6, 0.52, 0.94, c2, 0.07, 0.03, (math.radians(-18), 0.12, 0.2))
    soft(0.4, 0.82, -0.75, -0.6, 0.52, 0.9, fabric('6f7a6b'), 0.07, 0.03, (math.radians(-18), -0.1, -0.2))
    soft(-1.9, 1.7, -2.9, -0.7, 0.002, 0.022, fabric('e4ddcf', 90, 1), 0.008, 0.003)
    oak = wood()
    cyl(-0.1, -1.9, 0.33, 0.37, 0.42, oak)
    cyl(-0.1, -1.9, 0.02, 0.34, 0.16, oak)
    lathe(-0.2, -1.85, 0.37, VASE, CERAMIC('efe9de'))
    leaves(-0.2, -1.85, 0.58, 60, 0.22, 0.42, M('7b8663', 0.6), 0.07, 9)
    box(0.0, 0.24, -2.05, -1.88, 0.37, 0.395, M('8a4f38', 0.7))
    box(-0.75, 0.25, -0.035, 0, 1.22, 2.02, wood('a77a50', 'c69a6d', 'z'), 0.002)
    box(-0.725, 0.225, -0.037, -0.03, 1.245, 1.995, M('f1ece1', 0.9), 0)
    for x, z, r, col in ((-0.42, 1.55, 0.17, 'b5674a'), (-0.1, 1.7, 0.13, '5f6b5c')):
        o = cyl(x, 0, 0, 0.002, r, M(col, 0.95))
        o.rotation_euler.x = math.radians(90)
        o.location = (x, -0.0385, z)
    lathe(1.75, -0.6, 0, [(0, 0), (0.17, 0), (0.21, 0.2), (0.2, 0.36), (0.18, 0.36), (0.17, 0.3), (0, 0.3)], CERAMIC('b7ab99'))
    leaves(1.75, -0.6, 0.3, 190, 0.5, 1.35, M('4f6546', 0.45), 0.2, 3)
    camera((0.1, -5.4, 1.2), (0.1, 0, 1.0), 33)


def bath():
    shell(tiles('9fb0a6', 'b1c0b6', 'd8dad2'), concrete('a9a59c'), 'e8e4db')
    oak = wood()
    box(-0.75, 0.95, -0.52, 0, 0.5, 0.8, oak, 0.003)
    box(-0.77, 0.97, -0.54, 0, 0.8, 0.825, M('ece8df', 0.35), 0.003)
    lathe(0.1, -0.28, 0.825, [(0, 0.012), (0.12, 0), (0.17, 0.03), (0.21, 0.13), (0.2, 0.13), (0.16, 0.04), (0, 0.025)], M('f6f4ef', 0.2))
    brass = M('b9935a', 0.25, 1)
    tube([(0.1, 0, 1.08), (0.1, -0.2, 1.08), (0.1, -0.2, 1.03)], 0.011, brass, 0.04)
    for x in (-0.03, 0.23):
        tube([(x, 0, 1.08), (x, -0.06, 1.08)], 0.017, brass)
    o = cyl(0.1, 0, 0, 0.02, 0.42, M('ffffff', 0.02, 1), 128)
    o.rotation_euler.x = math.radians(90)
    o.location = (0.1, -0.03, 1.68)
    o = cyl(0.1, 0, 0, 0.018, 0.432, brass, 128)
    o.rotation_euler.x = math.radians(90)
    o.location = (0.1, -0.022, 1.68)
    lathe(-0.5, -0.25, 0.825, VASE, CERAMIC('d9cdb9'))
    leaves(-0.5, -0.25, 1.04, 56, 0.2, 0.38, M('66785a', 0.6), 0.07, 6)
    lathe(0.62, -0.22, 0.825, CUP, CERAMIC('8a5a44'))
    for i in range(3):
        soft(1.45, 1.85, -0.5, -0.15, 0.48 + i * 0.075, 0.55 + i * 0.075, fabric(['e9e3d6', 'c9b8a2', 'e9e3d6'][i], 300, 0.7), 0.03, 0.01)
    box(1.35, 1.95, -0.55, -0.1, 0.44, 0.475, oak)
    for x in (1.38, 1.9):
        box(x, x + 0.03, -0.5, -0.14, 0, 0.44, oak)
    camera((0.15, -4.2, 1.35), (0.15, 0, 1.22), 34)


def bedroom():
    shell(M('b9b3a4', 0.92).noise_bump(80, 0.15), planks(), depth=6)
    oak = wood()
    box(-1.05, 1.15, -0.09, -0.02, 0.2, 1.08, oak, 0.004)
    box(-0.95, 1.05, -2.15, -0.1, 0.14, 0.3, oak, 0.004)
    soft(-0.92, 1.02, -2.12, -0.12, 0.3, 0.52, fabric('efeae0'), 0.06, 0.005)
    soft(-1.0, 1.1, -2.2, -0.85, 0.36, 0.62, fabric('ddd5c6'), 0.09, 0.07)
    soft(-1.02, 1.12, -2.25, -1.6, 0.36, 0.66, fabric('8a7460', 150, 0.8), 0.08, 0.05)
    for x in (-0.86, 0.1):
        soft(x, x + 0.84, -0.42, -0.2, 0.5, 0.98, fabric('f3efe7'), 0.1, 0.06, (math.radians(-20), 0, 0))
        soft(x + 0.08, x + 0.76, -0.62, -0.46, 0.52, 0.92, fabric('b7a68f'), 0.09, 0.05, (math.radians(-24), 0, 0))
    for s in (-1.62, 1.35):
        box(s, s + 0.44, -0.45, -0.03, 0.02, 0.46, oak, 0.004)
    lathe(-1.4, -0.25, 0.46, [(0, 0), (0.08, 0), (0.1, 0.1), (0.06, 0.2), (0.015, 0.24), (0.015, 0.28)], CERAMIC('d9cdb9'))
    lathe(-1.4, -0.25, 0.7, [(0.17, 0), (0.12, 0.2), (0.118, 0.2)], M('f0e4cf', 0.9, Emission_Color=srgb('ffd9a0'), Emission_Strength=1.2))
    lathe(1.57, -0.25, 0.46, VASE, CERAMIC('6f6455'))
    leaves(1.57, -0.25, 0.67, 40, 0.18, 0.4, M('8b8a63', 0.6), 0.07, 2)
    camera((0.05, -5.3, 1.35), (0.05, 0, 0.98), 34)


def house():
    render, timber = M('efece5', 0.9).noise_bump(50, 0.2), wood('7a5638', '9c7450', 'z', 0.7)
    roof, dark = M('3a3c3d', 0.75), M('26282a', 0.4)

    def gable(x0, x1, y0, y1, h, top, mat, over=0.0, t=None):
        xm = (x0 + x1) / 2
        if t is None:
            pts = [(x0, 0), (x1, 0), (x1, h), (xm, top), (x0, h)]
        else:
            s = (top - h) / (xm - x0)
            pts = [(x0 - over, h - over * s), (xm, top), (x1 + over, h - over * s), (x1 + over, h - over * s + t), (xm, top + t), (x0 - over, h - over * s + t)]
        n = len(pts)
        v = [(x, y0, z) for x, z in pts] + [(x, y1, z) for x, z in pts]
        f = [tuple(range(n)), tuple(range(2 * n - 1, n - 1, -1))] + [(i, n + i, n + (i + 1) % n, (i + 1) % n) for i in range(n)]
        me = bpy.data.meshes.new('g')
        me.from_pydata(v, [], f)
        o = bpy.data.objects.new('g', me)
        bpy.context.collection.objects.link(o)
        put(o, mat)

    gable(-4, 4, 0, 11, 4.4, 8.6, render)
    gable(-4, 4, -0.35, 11.3, 4.42, 8.62, roof, 0.35, 0.2)
    glass = M('ffd9a3', 0.05, Emission_Color=srgb('ffc27a'), Emission_Strength=1.5)

    def window(x0, x1, z0, z1, parts=1):
        box(x0 - 0.07, x1 + 0.07, -0.06, 0.05, z0 - 0.07, z1 + 0.07, dark, 0.01)
        w = (x1 - x0) / parts
        for i in range(parts):
            box(x0 + i * w + 0.03, x0 + (i + 1) * w - 0.03, -0.075, -0.05, z0, z1, glass, 0)

    window(-3.2, 0.3, 0.12, 2.5, 3)
    window(-2.6, -1.2, 3.5, 5.2, 1)
    window(1.0, 2.6, 3.5, 5.2, 2)
    box(1.1, 3.4, -0.08, 0, 0, 2.75, timber, 0)
    for i in range(16):
        box(1.1 + i * 0.145, 1.1 + i * 0.145 + 0.125, -0.12, -0.05, 0, 2.75, timber, 0.004)
    box(1.75, 2.75, -0.15, -0.1, 0.05, 2.3, wood('5d3f28', '7a5638', 'z', 0.5), 0.004)
    box(-4.2, 4.2, -3.4, 0, -0.05, 0.06, concrete('b9b4aa'), 0.01)
    lawn = M('4a5c36', 1)
    n = lawn.node('ShaderNodeTexNoise', Scale=1.2, Detail=14, Roughness=0.8)
    lawn.link(lawn.coords(), n.inputs['Vector'])
    lawn.link(lawn.ramp(n.outputs['Fac'], [(0.3, '33442a'), (0.7, '65783f')]), lawn.p.inputs['Base Color'])
    bpy.ops.mesh.primitive_plane_add(size=200, location=(0, 0, -0.06))
    put(bpy.context.object, lawn)
    green = M('4d6440', 0.7)
    for i, (x, y, h) in enumerate(((-6.6, 1.5, 6), (6.8, 3, 7.5), (-9.5, 7, 8), (10, 8, 8))):
        tube([(x, y, 0), (x + 0.15, y, h * 0.5)], 0.12, M('4b3a2a', 0.9))
        leaves(x + 0.1, y, h * 0.32, 5200, 2.1, h * 0.72, green, 0.34, i)
    for i in range(7):
        leaves(-4.8 + i * 0.75 if i < 2 else 2.9 + i * 0.35, -1.6 - (i % 3) * 0.4, 0, 260, 0.45, 0.95, M(['6d7d4f', '8a8d5c', '566b45'][i % 3], 0.7), 0.16, 20 + i)
    world('8fa6c4', 0.75)
    area((-12, -14, 12), (0, 0, 3), (14, 10), 2600, 'ffd9c0')
    sun((0.75, 0.75, -0.42), 1.5, 'ffc79a', 3)
    camera((-2.6, -15.5, 1.9), (0.1, 0, 3.75), 40)


SCENES = {
    'fertig': kitchen, 'putz': lambda: site(True), 'roh': lambda: site(False),
    'wohnen': living, 'bad': bath, 'schlafen': bedroom, 'haus': house,
}
scale = int(sys.argv[1])
os.makedirs(os.path.join(HERE, 'photos'), exist_ok=True)
for name in sys.argv[2:]:
    reset()
    WIDE = name == 'kueche'
    SCENES['fertig' if WIDE else name]()
    s = bpy.context.scene
    s.render.engine = 'CYCLES'
    s.cycles.device = 'CPU'
    s.cycles.samples = 24 if scale < 60 else 72
    s.cycles.use_adaptive_sampling = True
    s.cycles.use_denoising = True
    s.cycles.max_bounces = 7
    s.render.resolution_x, s.render.resolution_y, s.render.resolution_percentage = 1080, 1350, scale
    s.view_settings.view_transform = 'AgX'
    s.view_settings.look = 'AgX - Medium High Contrast'
    s.view_settings.exposure = 0.35
    s.render.image_settings.file_format = 'JPEG'
    s.render.image_settings.quality = 90
    s.render.filepath = os.path.join(HERE, 'photos', name + '.jpg')
    bpy.ops.render.render(write_still=True)
    print('DONE', name, flush=True)
