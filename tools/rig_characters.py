#!/usr/bin/env python3
"""Rig character GLBs with baked Walk/Idle animations (v2 overhaul, W1).

Static (unskinned) humanoid/quadruped meshes get a heuristic skeleton fitted to
the geometry bounding box + detected hand positions, smooth Gaussian skin
weights (bind pose = original geometry), and FK-baked Walk/Idle clips.
Already-skinned GLBs keep geometry+skeleton and only get Walk/Idle clips
appended, targeting primary bones matched by name.

Pipeline per file: gltf-transform copy (decompress meshopt) -> dequantize ->
python rig (raw GLB container edits) -> prune -> meshopt -> verify.
Originals are backed up to tools/rig-backup/ before the first overwrite.

Usage: python rig_characters.py [--only sheru_bhai.glb] [--animals]
"""
import argparse, json, math, os, re, shutil, struct, subprocess, sys
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MODELS = os.path.join(ROOT, 'public', 'models')
TMP = os.path.join(ROOT, 'tools', '_rig_tmp')
BACKUP = os.path.join(ROOT, 'tools', 'rig-backup')
NODE = shutil.which('node') or 'node'
CLI = os.path.join(ROOT, 'node_modules', '@gltf-transform', 'cli', 'bin', 'cli.js')

SKIP_FILES = {
    # seated rider fused with its motorbike: a walking rig makes no sense and
    # it is only ever shown attached to the drivable bike. Left static.
    'indian_bikes_driving_3d_character_model.glb',
}
# Files whose runtime loader applies an Rx rotation (registry "rx") — bake that
# rotation into the geometry so the skeleton is built upright. The registry rx
# entry must be removed for these (see report output).
PRE_ROTATE_X = {'indian_old_village_man.glb': 90.0}

# ---------------------------------------------------------------- glb container

def read_glb(path):
    data = open(path, 'rb').read()
    assert data[:4] == b'glTF', path
    version, length = struct.unpack('<II', data[4:12])
    jlen, jtype = struct.unpack('<II', data[12:20])
    gj = json.loads(data[20:20 + jlen])
    off = 20 + jlen
    bin_data = b''
    while off < length:
        clen, ctype = struct.unpack('<II', data[off:off + 8])
        if ctype == 0x004E4942:
            bin_data = data[off + 8:off + 8 + clen]
        off += 8 + clen
    return gj, bytearray(bin_data)

def write_glb(path, gj, bin_data):
    jb = json.dumps(gj, separators=(',', ':')).encode()
    jb += b' ' * ((4 - len(jb) % 4) % 4)
    bb = bytes(bin_data)
    bb += b'\x00' * ((4 - len(bb) % 4) % 4)
    total = 12 + 8 + len(jb) + 8 + len(bb)
    with open(path, 'wb') as f:
        f.write(struct.pack('<III', 0x46546C67, 2, total))
        f.write(struct.pack('<II', len(jb), 0x4E4F534A))
        f.write(jb)
        f.write(struct.pack('<II', len(bb), 0x004E4942))
        f.write(bb)

COMP_DTYPE = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
TYPE_COUNT = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT2': 4, 'MAT3': 9, 'MAT4': 16}

class GlbEditor:
    """Raw-GLB editor: appends new buffer data; existing accessors stay valid."""
    def __init__(self, gj, bin_data):
        self.g = gj
        self.bin = bin_data
        # buffers[0] is the GLB binary buffer
        if not self.g.get('buffers'):
            self.g['buffers'] = [{'byteLength': 0}]
        self.g.setdefault('bufferViews', [])
        self.g.setdefault('accessors', [])

    def append_bytes(self, raw: bytes):
        while len(self.bin) % 4:
            self.bin.append(0)
        off = len(self.bin)
        self.bin.extend(raw)
        self.g['bufferViews'].append({'buffer': 0, 'byteOffset': off, 'byteLength': len(raw)})
        self.g['buffers'][0]['byteLength'] = len(self.bin)
        return len(self.g['bufferViews']) - 1

    def add_accessor(self, raw: bytes, comp_type, atype, count, mins=None, maxs=None):
        bv = self.append_bytes(raw)
        acc = {'bufferView': bv, 'componentType': comp_type, 'count': int(count), 'type': atype}
        if mins is not None: acc['min'] = [float(x) for x in mins]
        if maxs is not None: acc['max'] = [float(x) for x in maxs]
        self.g['accessors'].append(acc)
        return len(self.g['accessors']) - 1

    def decode(self, acc_idx):
        acc = self.g['accessors'][acc_idx]
        comp = acc['componentType']
        dtype = COMP_DTYPE[comp]
        ncomp = TYPE_COUNT[acc['type']]
        count = acc['count']
        elem = np.dtype(dtype).itemsize * ncomp
        bv = self.g['bufferViews'][acc['bufferView']]
        stride = bv.get('byteStride', elem)
        start = bv.get('byteOffset', 0) + acc.get('byteOffset', 0)
        raw = bytes(self.bin[start:start + stride * (count - 1) + elem]) if count else b''
        if stride != elem:
            if count:
                rows = [np.frombuffer(raw[i * stride:i * stride + elem], dtype=dtype) for i in range(count)]
                arr = np.array(rows, dtype=dtype)
            else:
                arr = np.zeros((0, ncomp), dtype=dtype)
        else:
            arr = np.frombuffer(raw, dtype=dtype).reshape(count, ncomp)
        if acc.get('normalized'):
            info = np.iinfo(dtype) if np.issubdtype(dtype, np.integer) else None
            if info is not None:
                if dtype == np.int8: arr = arr.astype(np.float32) / 127.0
                elif dtype == np.int16: arr = arr.astype(np.float32) / 32767.0
                elif np.issubdtype(dtype, np.unsignedinteger):
                    arr = arr.astype(np.float32) / float(info.max)
                arr = np.clip(arr, -1.0, 1.0)
        return arr

# ---------------------------------------------------------------- maths helpers

def quat_to_mat(q):
    x, y, z, w = q
    return np.array([
        [1 - 2*(y*y + z*z), 2*(x*y - z*w), 2*(x*z + y*w)],
        [2*(x*y + z*w), 1 - 2*(x*x + z*z), 2*(y*z - x*w)],
        [2*(x*z - y*w), 2*(y*z + x*w), 1 - 2*(x*x + y*y)],
    ], dtype=np.float64)

def trs_matrix(node):
    m = np.eye(4)
    if 'matrix' in node:
        return np.array(node['matrix'], dtype=np.float64).reshape(4, 4, order='F')
    t = node.get('translation', [0, 0, 0])
    r = node.get('rotation', [0, 0, 0, 1])
    s = node.get('scale', [1, 1, 1])
    m[:3, :3] = quat_to_mat(r) * np.array(s)
    m[:3, 3] = t
    return m

def axis_angle_mat(axis, angle):
    a = np.asarray(axis, dtype=np.float64)
    n = np.linalg.norm(a)
    if n < 1e-9 or abs(angle) < 1e-12:
        return np.eye(3)
    a = a / n
    x, y, z = a
    c, s = math.cos(angle), math.sin(angle)
    C = 1 - c
    return np.array([
        [c + x*x*C, x*y*C - z*s, x*z*C + y*s],
        [y*x*C + z*s, c + y*y*C, y*z*C - x*s],
        [z*x*C - y*s, z*y*C + x*s, c + z*z*C],
    ])

def mat_to_quat(m):
    # m: 3x3 rotation (already orthonormalised)
    tr = m[0, 0] + m[1, 1] + m[2, 2]
    if tr > 0:
        s = math.sqrt(tr + 1.0) * 2
        w = 0.25 * s
        x = (m[2, 1] - m[1, 2]) / s
        y = (m[0, 2] - m[2, 0]) / s
        z = (m[1, 0] - m[0, 1]) / s
    elif m[0, 0] > m[1, 1] and m[0, 0] > m[2, 2]:
        s = math.sqrt(1.0 + m[0, 0] - m[1, 1] - m[2, 2]) * 2
        w = (m[2, 1] - m[1, 2]) / s
        x = 0.25 * s
        y = (m[0, 1] + m[1, 0]) / s
        z = (m[0, 2] + m[2, 0]) / s
    elif m[1, 1] > m[2, 2]:
        s = math.sqrt(1.0 + m[1, 1] - m[0, 0] - m[2, 2]) * 2
        w = (m[0, 2] - m[2, 0]) / s
        x = (m[0, 1] + m[1, 0]) / s
        y = 0.25 * s
        z = (m[1, 2] + m[2, 1]) / s
    else:
        s = math.sqrt(1.0 + m[2, 2] - m[0, 0] - m[1, 1]) * 2
        w = (m[1, 0] - m[0, 1]) / s
        x = (m[0, 2] + m[2, 0]) / s
        y = (m[1, 2] + m[2, 1]) / s
        z = 0.25 * s
    q = np.array([x, y, z, w], dtype=np.float64)
    n = np.linalg.norm(q)
    return q / n if n > 0 else np.array([0, 0, 0, 1.0])

def decompose(m):
    """(translation, quaternion xyzw, scale) from a 4x4 matrix."""
    t = m[:3, 3].copy()
    cols = m[:3, :3]
    scale = np.linalg.norm(cols, axis=0)
    scale[scale == 0] = 1.0
    rot = cols / scale
    # orthonormalise via SVD polar factor (keeps handedness sane)
    try:
        u, _, vt = np.linalg.svd(rot)
        r = u @ vt
        if np.linalg.det(r) < 0:
            u[:, -1] *= -1
            r = u @ vt
    except np.linalg.LinAlgError:
        r = rot
    return t, mat_to_quat(r), scale

def world_matrices(g):
    nodes = g.get('nodes', [])
    parent = {}
    for i, nd in enumerate(nodes):
        for c in nd.get('children', []):
            parent[c] = i
    world = [None] * len(nodes)
    def compute(i):
        if world[i] is not None: return world[i]
        local = trs_matrix(nodes[i])
        world[i] = compute(parent[i]) @ local if i in parent else local
        return world[i]
    for i in range(len(nodes)):
        compute(i)
    roots = []
    scenes = g.get('scenes', [])
    if scenes:
        roots = scenes[0].get('nodes', [])
    return world, parent, roots

# ---------------------------------------------------------------- FK animation

def bake_animation(nodes_count, parents, roots, world_rest, targets, frames, offset_fn):
    """targets: {node_idx: fn(t) -> 3x3 world-space incremental rotation}.
    offset_fn(t) -> translation offset applied at the (single) root target bone.
    Returns glTF animation dict ('Walk'/'Idle' filled by caller)."""
    times = np.array([f[0] for f in frames], dtype=np.float32)
    n = len(frames)
    # per-node channels accumulated across frames
    rot_keys = {node: np.zeros((n, 4), dtype=np.float32) for node in targets}
    trans_keys = {}
    scale_keys = {}
    rest_scale = {}
    for node in targets:
        _, _, sc = decompose(world_rest[node])
        rest_scale[node] = sc
    order = []
    def visit(i):
        order.append(i)
        for c in range(nodes_count):
            if parents.get(c) == i:
                order.append(c) if False else None
    # build children lists, BFS from roots in parent-before-child order
    children = {}
    for c, p in parents.items():
        children.setdefault(p, []).append(c)
    order = []
    queue = list(roots)
    seen = set()
    while queue:
        i = queue.pop(0)
        if i in seen: continue
        seen.add(i)
        order.append(i)
        queue.extend(children.get(i, []))
    if len(order) < nodes_count:  # disconnected extras: append rest
        order.extend([i for i in range(nodes_count) if i not in seen])

    for fi, (t, _payload) in enumerate(frames):
        world_anim = {}
        off = offset_fn(t) if offset_fn else np.zeros(3)
        for i in order:
            p = parents.get(i)
            if p is None:
                base = world_rest[i].copy()
            else:
                base = world_anim[p] @ np.linalg.inv(world_rest[p]) @ world_rest[i]
            if i in targets:
                r_inc = targets[i](t)
                piv = base[:3, 3].copy()
                homog = np.eye(4)
                homog[:3, :3] = r_inc
                homog[:3, 3] = piv - r_inc @ piv
                anim = homog @ base
                if fi == 0 and p is None and np.linalg.norm(off) > 0:
                    pass
                if p is None:
                    anim[:3, 3] += off
                if i not in trans_keys:
                    trans_keys[i] = np.zeros((n, 3), dtype=np.float32)
                    scale_keys[i] = np.zeros((n, 3), dtype=np.float32)
                parent_anim = world_anim[p] if p is not None else np.eye(4)
                local = np.linalg.inv(parent_anim) @ anim
                tv, qv, sv = decompose(local)
                rot_keys[i][fi] = qv
                trans_keys[i][fi] = tv
                scale_keys[i][fi] = sv
                world_anim[i] = anim
            else:
                world_anim[i] = base
    return times, rot_keys, trans_keys, scale_keys, rest_scale

def swing_axis(rest_dir, fwd_vec):
    a = np.cross(np.asarray(rest_dir, dtype=np.float64), np.asarray(fwd_vec, dtype=np.float64))
    n = np.linalg.norm(a)
    if n < 1e-6:
        return np.array([1.0, 0, 0])
    return a / n

def rot_swing(axis, angle):
    return lambda t: axis_angle_mat(axis, angle(t) if callable(angle) else angle)

WALK_FPS = 24

def humanoid_angle(kind, side):
    """Returns fn(t_seconds) -> swing angle (rad), positive = rotate rest dir toward facing."""
    ph = 0.0 if side == 'L' else math.pi
    if kind == 'thigh':
        return lambda t: 0.50 * math.sin(2 * math.pi * t + ph)
    if kind == 'shin':
        return lambda t: -(0.12 + 0.42 * (max(0.0, math.sin(2 * math.pi * t + ph - 0.85)) ** 1.3))
    if kind == 'upperarm':
        return lambda t: 0.40 * math.sin(2 * math.pi * t + ph + math.pi)
    if kind == 'forearm':
        return lambda t: 0.32 + 0.16 * math.sin(2 * math.pi * t + ph + math.pi)
    if kind == 'hand':
        return lambda t: -0.10 * math.sin(2 * math.pi * t + ph + math.pi)
    return lambda t: 0.0

def humanoid_idle_angle(kind, side):
    ph = 0.0 if side == 'L' else math.pi
    if kind in ('thigh', 'shin'):
        return lambda t: 0.008 * math.sin(math.pi * t + ph)
    if kind == 'upperarm':
        return lambda t: 0.035 * math.sin(math.pi * t + ph)
    if kind == 'forearm':
        return lambda t: 0.05 + 0.02 * math.sin(math.pi * t + ph)
    return lambda t: 0.0

# ---------------------------------------------------------------- detection

def detect_axes(points):
    """points Nx3 (world/baked). Returns dict with axes and canonical coords helpers."""
    mins = points.min(axis=0); maxs = points.max(axis=0)
    ext = maxs - mins
    H = float(ext[1])
    lat_idx = 0 if ext[0] >= ext[2] else 2
    fwd_idx = 2 if lat_idx == 0 else 0
    # forward sign: toes (low verts) extend farther forward than heels backward.
    low = points[points[:, 1] < mins[1] + 0.08 * H]
    def margin(pts):
        if len(pts) == 0: return 0.0
        c = 0.5 * (pts[:, fwd_idx].min() + pts[:, fwd_idx].max())
        # use global centre instead for comparability
        gc = 0.5 * (mins[fwd_idx] + maxs[fwd_idx])
        return float(pts[:, fwd_idx].max() - gc) - float(gc - pts[:, fwd_idx].min())
    m_toe = margin(low)
    shinband = points[(points[:, 1] > mins[1] + 0.02 * H) & (points[:, 1] < mins[1] + 0.22 * H)]
    m_shin = margin(shinband)
    high = points[points[:, 1] > mins[1] + 0.86 * H]
    m_head = margin(high)
    # foot-shift signal: foot cluster centroid sits forward of the shin cluster
    # centroid (same lateral side). Positive => feet point toward +fwd axis.
    fwd_sign0 = 1.0 if (m_toe + m_shin) >= 0 else -1.0
    lat_axis = np.zeros(3); lat_axis[lat_idx] = 1.0
    lat_c = 0.5 * (mins[lat_idx] + maxs[lat_idx])
    shifts = []
    for s in (1.0, -1.0):
        def side_mask(pts, ylo, yhi):
            return (pts[:, 1] > mins[1] + ylo * H) & (pts[:, 1] < mins[1] + yhi * H) & \
                   ((pts[:, lat_idx] - lat_c) * s > 0.02 * H) & ((pts[:, lat_idx] - lat_c) * s < 0.20 * H)
        mf = side_mask(points, 0.0, 0.08); mm = side_mask(points, 0.14, 0.32)
        if mf.sum() >= 5 and mm.sum() >= 5:
            shifts.append(float(points[mf][:, fwd_idx].mean() - points[mm][:, fwd_idx].mean()))
    m_footshift = float(np.mean(shifts)) if shifts else 0.0
    if fwd_sign0 < 0:
        m_footshift = -m_footshift if False else m_footshift  # raw +axis measure; sign handled below
    # score in +axis units (all margins are +axis-positive already)
    score = m_toe * 1.5 + m_shin * 0.7 + m_head * 0.5 + m_footshift * 2.0
    fwd_sign = 1.0 if score >= 0 else -1.0
    fwd_vec = np.zeros(3); fwd_vec[fwd_idx] = fwd_sign
    up_vec = np.array([0.0, 1.0, 0.0])
    left_vec = np.cross(up_vec, fwd_vec)
    # torso centre along left/fwd axes
    band = points[(points[:, 1] > mins[1] + 0.38 * H) & (points[:, 1] < mins[1] + 0.78 * H)]
    if len(band) < 10: band = points
    cu = float(np.median(band @ left_vec))
    cw = float(np.median(band @ fwd_vec))
    return {
        'mins': mins, 'maxs': maxs, 'H': H, 'lat_idx': lat_idx, 'fwd_idx': fwd_idx,
        'fwd_vec': fwd_vec, 'left_vec': left_vec, 'up_vec': up_vec, 'cu': cu, 'cw': cw,
        'm_toe': m_toe, 'm_head': m_head, 'm_shin': m_shin, 'm_footshift': m_footshift,
    }

def canonical(points, det):
    u = points @ det['left_vec'] - det['cu']
    w = points @ det['fwd_vec'] - det['cw']
    y = points[:, 1] - det['mins'][1]
    return u, y, w

def from_canonical(u_frac, y_frac, w_frac, det):
    """fractions of H -> 3d point."""
    H = det['H']
    c = det['left_vec'] * det['cu'] + det['fwd_vec'] * det['cw'] + np.array([0.0, det['mins'][1], 0.0])
    return c + det['left_vec'] * (u_frac * H) + det['up_vec'] * (y_frac * H) + det['fwd_vec'] * (w_frac * H)

def face_yaw_deg(det):
    """rotation.y (deg) to add so authored forward maps to +Z (three.js convention)."""
    f = det['fwd_vec']
    return math.degrees(math.atan2(f[0], f[2])) * -1.0  # Ry(theta) maps +Z to (sin,0,cos); we need Ry*-1? see below

def yaw_to_face_plus_z(det):
    """theta such that rotating model by Ry(theta) makes its forward become +Z.
    Forward vector f after Ry(t): (f.x cos t + f.z sin t, 0, -f.x sin t + f.z cos t).
    Want result (0,0,1): t = atan2(f.x, f.z) when f is +/-X or +/-Z... solve: cos component:
    For f=+Z: t=0. For f=+X: need (cos t, 0, -sin t)=(0,0,1) -> t=-90deg.
    General unit f in XZ plane: t = atan2(f.x, f.z) gives Ry(t) applied to... use
    t = -atan2(f.x, f.z)?? Check f=+X: atan2(1,0)=90 -> -90 correct. f=+Z: atan2(0,1)=0 correct.
    f=-Z: atan2(0,-1)=180 -> -180 == 180 correct. f=-X: atan2(-1,0)=-90 -> +90 correct."""
    f = det['fwd_vec']
    return -math.degrees(math.atan2(f[0], f[2]))

# ---------------------------------------------------------------- humanoid skeleton

def build_humanoid(points, det):
    """Returns bones list [{name,parent,pos,end,kind,side}] and segments per bone."""
    H = det['H']
    u, y, w = canonical(points, det)
    bones = []
    def add(name, parent, pos, end, kind, side=''):
        bones.append({'name': name, 'parent': parent, 'pos': np.asarray(pos, float),
                      'end': np.asarray(end, float), 'kind': kind, 'side': side})
        return len(bones) - 1
    P = lambda a, b, c: from_canonical(a, b, c, det)
    pelvis = P(0, 0.52, 0); spine_p = P(0, 0.66, 0); neckbase = P(0, 0.80, 0)
    neck_p = P(0, 0.845, 0); head_p = P(0, 0.90, 0); headtip = P(0, 0.995, 0)
    hips = add('hips', -1, pelvis, spine_p, 'hips')
    spine = add('spine', hips, spine_p, neckbase, 'spine')
    neck = add('neck', spine, neckbase, neck_p, 'neck')
    head = add('head', neck, neck_p, headtip, 'head')
    idx = {}
    for side, s in (('L', 1.0), ('R', -1.0)):
        shoulder = P(s * 0.115, 0.795, 0)
        # hand tip: farthest vertex from shoulder in (u,y), lateral-dominant
        mask = (s * u > 0.15 * H) & (y > 0.28 * H) & (y < 0.93 * H)
        if mask.sum() >= 10:
            cand = np.where(mask)[0]
            d2 = (u[cand] - s * 0.115 * H) ** 2 + (y[cand] - 0.795 * H) ** 2
            hi = cand[int(np.argmax(d2))]
            hand_u, hand_y, hand_w = float(u[hi]) / H, float(y[hi]) / H, float(np.clip(w[hi] / H, -0.18, 0.18))
        else:
            hand_u, hand_y, hand_w = s * 0.42, 0.75, 0.0
        elbow = P((s * 0.115 + hand_u) / 2 + s * 0.01, (0.795 + hand_y) / 2 - 0.01, hand_w * 0.4)
        hand = P(hand_u, hand_y, hand_w)
        hand_dir = hand - elbow
        n = np.linalg.norm(hand_dir) or 1.0
        hand_end = hand + hand_dir / n * 0.09 * H
        ua = add(f'upperArm_{side}', neck, shoulder, elbow, 'upperarm', side)
        fa = add(f'forearm_{side}', ua, elbow, hand, 'forearm', side)
        ha = add(f'hand_{side}', fa, hand, hand_end, 'hand', side)
        idx[f'ua{side}'] = ua; idx[f'fa{side}'] = fa; idx[f'ha{side}'] = ha
        hip_j = P(s * 0.055, 0.52, 0)
        knee = P(s * 0.065, 0.27, 0)
        ankle = P(s * 0.065, 0.045, 0)
        toe = P(s * 0.065, 0.02, 0.085)
        th = add(f'thigh_{side}', hips, hip_j, knee, 'thigh', side)
        sh = add(f'shin_{side}', th, knee, ankle, 'shin', side)
        ft = add(f'foot_{side}', sh, ankle, toe, 'foot', side)
        idx[f'th{side}'] = th; idx[f'sh{side}'] = sh; idx[f'ft{side}'] = ft; idx[f'hip{side}'] = hip_j
    # segments per bone (list of (a,b))
    segs = {i: [(b['pos'], b['end'])] for i, b in enumerate(bones)}
    segs[hips].append((idx['hipL'], idx['hipR']))  # pelvis bar weighted to hips
    return bones, segs, idx

def compute_weights(points, bones, segs, sigma):
    n = len(points)
    nb = len(bones)
    weights = np.zeros((n, nb), dtype=np.float32)
    # min distance per bone
    for bi, seglist in segs.items():
        best = np.full(n, np.inf)
        for a, b in seglist:
            ab = b - a
            denom = float(ab @ ab) or 1e-12
            for s in range(0, n, 20000):
                chunk = points[s:s + 20000]
                t = np.clip(((chunk - a) @ ab) / denom, 0.0, 1.0)
                proj = a + np.outer(t, ab)
                d = np.linalg.norm(chunk - proj, axis=1)
                best[s:s + 20000] = np.minimum(best[s:s + 20000], d)
        weights[:, bi] = np.exp(-((best / sigma) ** 2)).astype(np.float32)
    # top-4 per vertex
    top_idx = np.argpartition(-weights, 4, axis=1)[:, :4]
    top_w = np.take_along_axis(weights, top_idx, axis=1)
    ssum = top_w.sum(axis=1, keepdims=True)
    bad = (ssum[:, 0] <= 1e-9)
    if bad.any():
        top_idx[bad] = 0
        top_w[bad] = 1.0
        ssum[bad] = 1.0
    top_w = (top_w / ssum).astype(np.float32)
    return top_idx.astype(np.uint16), top_w

# ---------------------------------------------------------------- quadrupeds

def build_quadruped(points, det):
    H = det['H']
    fwd_idx = det['fwd_idx']; lat_idx = det['lat_idx']
    fwd_vec = det['fwd_vec']
    # length axis coordinate along fwd (signed: +front)
    f = (points @ fwd_vec)
    lat = (points @ det['left_vec'])
    mins = det['mins']
    len_ext = float(f.max() - f.min())
    lat_ext = float(lat.max() - lat.min())
    clen = 0.5 * (f.min() + f.max())
    clat = float(np.median(lat[(points[:, 1] > mins[1] + 0.3 * H) & (points[:, 1] < mins[1] + 0.8 * H)])) if len(points) else 0.0
    def Pt(along_frac, y_frac, lat_frac):
        """along/lat in metres offset from centres."""
        c = fwd_vec * clen + det['left_vec'] * clat + np.array([0.0, mins[1], 0.0])
        return c + fwd_vec * along_frac + det['up_vec'] * (y_frac * H) + det['left_vec'] * lat_frac
    bones = []
    def add(name, parent, pos, end, kind, side=''):
        bones.append({'name': name, 'parent': parent, 'pos': np.asarray(pos, float),
                      'end': np.asarray(end, float), 'kind': kind, 'side': side})
        return len(bones) - 1
    root_p = Pt(0, 0.60, 0)
    spine_p = Pt(0.22 * len_ext, 0.64, 0)
    neck_p = Pt(0.38 * len_ext, 0.72, 0)
    head_p = Pt(0.47 * len_ext, 0.82, 0)
    rear_p = Pt(-0.32 * len_ext, 0.56, 0)
    hips = add('hips', -1, root_p, spine_p, 'hips')
    spine = add('spine', hips, spine_p, neck_p, 'spine')
    neck = add('neck', spine, neck_p, head_p, 'neck')
    head = add('head', neck, head_p, Pt(0.56 * len_ext, 0.88, 0), 'head')
    # rear body segment weighted to hips
    legpos = {}
    for sname, ss in (('L', 1.0), ('R', -1.0)):
        for ename, es in (('F', 1.0), ('B', -1.0)):
            top = Pt(es * 0.30 * len_ext, 0.52, ss * 0.30 * lat_ext)
            knee = Pt(es * 0.30 * len_ext, 0.28, ss * 0.32 * lat_ext)
            hoof = Pt(es * 0.30 * len_ext + fwd_vec.dot(np.array([0.0, 0, 0])) * 0 + es * 0.02 * len_ext, 0.03, ss * 0.32 * lat_ext)
            u = add(f'uleg_{ename}{sname}', hips, top, knee, 'thigh', ename + sname)
            l = add(f'lleg_{ename}{sname}', u, knee, hoof, 'shin', ename + sname)
            fh = add(f'foot_{ename}{sname}', l, hoof, Pt(es * 0.34 * len_ext, 0.01, ss * 0.32 * lat_ext), 'foot', ename + sname)
            legpos[ename + sname] = top
    segs = {i: [(b['pos'], b['end'])] for i, b in enumerate(bones)}
    segs[hips].append((root_p, rear_p))
    return bones, segs, {'len_ext': len_ext}

def quad_angle(kind, side):
    # diagonal pairs: FL+BR phase 0, FR+BL phase pi
    ph = 0.0 if side in ('FL', 'BR') else math.pi
    if kind == 'thigh':
        return lambda t: 0.42 * math.sin(2 * math.pi * t + ph)
    if kind == 'shin':
        return lambda t: -(0.10 + 0.30 * (max(0.0, math.sin(2 * math.pi * t + ph - 0.8)) ** 1.3))
    return lambda t: 0.0

# ---------------------------------------------------------------- animation assembly

def make_walk_idle(bones, parents, roots, world_rest, det, quad=False):
    """bones: list with kind/side/pos/end; parents/roots/world for FK.
    Returns [walk_anim_dict_data, idle_anim_dict_data] raw sampler payloads:
    each = (times, channels) where channels = {node: (rot_keys, trans_keys_or_None, scale_keys_or_None)}"""
    fwd = det['fwd_vec']; up = det['up_vec']; left = det['left_vec']
    H = det['H']
    kind_by_node = {}
    # bone index in `bones` == node index offset handled by caller via node_of_bone map
    return None  # replaced by build_animations_for_edit below

def build_animations_for_edit(args):
    """args dict keys:
       bones_node: list of node indices aligned with bones list (kind/side/pos/end)
       parents: {node:parent}, roots:[...], world_rest:[4x4 per node]
       det: detection dict, quad: bool, root_bone_node: hips node idx
       foot_angle_fn(kind, side, t) -> angle (for foot compensation), angle_fn(kind, side, t)
       idle_angle_fn(...)
       hips_offset(t, phase) -> vec3 (walk), idle_hips_offset
       extra axis overrides {node: axisVec}
    Returns (walk_data, idle_data) each: times(float32[]), {node:(rot,trans,scale,rest_scale)}"""
    out = []
    for mode in ('walk', 'idle'):
        if mode == 'walk':
            frames = [(i / WALK_FPS, None) for i in range(WALK_FPS + 1)]
            period = 1.0
        else:
            frames = [(i * 2.0 / 48.0, None) for i in range(49)]
            period = 2.0
        targets = {}
        for node_idx, bone in args['bone_nodes'].items():
            kind, side = bone['kind'], bone['side']
            if kind == 'none':
                continue
            if mode == 'walk':
                if kind == 'hips':
                    def hips_rot(t, period=period):
                        ph = 2 * math.pi * t / period
                        r = axis_angle_mat(args['det']['fwd_vec'], 0.055 * math.sin(ph))
                        r = r @ axis_angle_mat(args['det']['left_vec'], 0.03)
                        r = r @ axis_angle_mat(args['det']['up_vec'], -0.05 * math.sin(ph))
                        return r
                    targets[node_idx] = hips_rot
                elif kind in ('spine', 'neck', 'head'):
                    ax = args['axis_override'].get(node_idx, args['det']['up_vec'])
                    if kind == 'spine':
                        fn = lambda t: 0.07 * math.sin(2 * math.pi * t / period)
                    elif kind == 'neck':
                        fn = lambda t: -0.04 * math.sin(2 * math.pi * t / period)
                    else:
                        fn = lambda t: -0.03 * math.sin(2 * math.pi * t / period)
                    targets[node_idx] = (lambda ax=ax, fn=fn: (lambda t: axis_angle_mat(ax, fn(t))))()
                    if kind == 'head':
                        sw = swing_axis(bone['end'] - bone['pos'], args['det']['fwd_vec'])
                        def head_rot(t, sw=sw, period=period):
                            return axis_angle_mat(args['det']['up_vec'], -0.03 * math.sin(2 * math.pi * t / period)) @ \
                                   axis_angle_mat(sw, 0.03 * math.sin(4 * math.pi * t / period))
                        targets[node_idx] = head_rot
                elif kind == 'foot':
                    def foot_rot(t, bone=bone, node_idx=node_idx):
                        a_thigh = args['angle_fn']('thigh', bone['side'], t)
                        a_shin = args['angle_fn']('shin', bone['side'], t)
                        ang = -0.45 * (a_thigh + a_shin)
                        return axis_angle_mat(swing_axis(bone['end'] - bone['pos'], args['det']['fwd_vec']), ang)
                    targets[node_idx] = foot_rot
                else:
                    sw = swing_axis(bone['end'] - bone['pos'], args['det']['fwd_vec'])
                    fn = args['angle_fn']
                    targets[node_idx] = (lambda sw=sw, kind=kind, side=side, fn=fn:
                                         (lambda t: axis_angle_mat(sw, fn(kind, side, t))))()
            else:  # idle
                if kind == 'hips':
                    def hips_rot_i(t, period=period):
                        ph = 2 * math.pi * t / period
                        r = axis_angle_mat(args['det']['fwd_vec'], 0.010 * math.sin(ph))
                        return r @ axis_angle_mat(args['det']['left_vec'], 0.012)
                    targets[node_idx] = hips_rot_i
                elif kind == 'head':
                    sw = swing_axis(bone['end'] - bone['pos'], args['det']['fwd_vec'])
                    targets[node_idx] = lambda t, sw=sw: axis_angle_mat(sw, -0.015 * math.sin(math.pi * t))
                elif kind == 'spine':
                    sw = swing_axis(bone['end'] - bone['pos'], args['det']['fwd_vec'])
                    targets[node_idx] = lambda t, sw=sw: axis_angle_mat(sw, 0.020 * math.sin(math.pi * t))
                elif kind in ('thigh', 'shin', 'upperarm', 'forearm', 'hand', 'foot'):
                    sw = swing_axis(bone['end'] - bone['pos'], args['det']['fwd_vec'])
                    fn = args['idle_angle_fn']
                    targets[node_idx] = (lambda sw=sw, kind=kind, side=side, fn=fn:
                                         (lambda t: axis_angle_mat(sw, fn(kind, side, t))))()
                else:
                    continue
        if mode == 'walk':
            def offset_fn(t, det=args['det']):
                H = det['H']
                ph = 2 * math.pi * t
                return (det['left_vec'] * (0.008 * H * math.sin(ph)) +
                        det['up_vec'] * (0.020 * H * math.sin(2 * ph + 0.6) + 0.008 * H))
        else:
            def offset_fn(t, det=args['det']):
                H = det['H']
                return (det['left_vec'] * (0.010 * H * math.sin(math.pi * t)) +
                        det['up_vec'] * (0.004 * H * math.sin(2 * math.pi * t)))
        times, rot_keys, trans_keys, scale_keys, rest_scale = bake_animation(
            args['nodes_count'], args['parents'], args['roots'], args['world_rest'],
            targets, frames, offset_fn)
        channels = {}
        for node in targets:
            channels[node] = (rot_keys[node], trans_keys.get(node), scale_keys.get(node), rest_scale[node])
        out.append((times, channels))
    return out

def append_animations(edit, anim_datas, names=('Walk', 'Idle')):
    g = edit.g
    g.setdefault('animations', [])
    for (times, channels), name in zip(anim_datas, names):
        # drop existing same-name animation
        g['animations'] = [a for a in g['animations'] if a.get('name') != name]
        anim = {'name': name, 'channels': [], 'samplers': []}
        t_acc = edit.add_accessor(times.astype(np.float32).tobytes(), 5126, 'SCALAR', len(times),
                                  mins=[float(times[0])], maxs=[float(times[-1])])
        for node, (rot, trans, scale, rest_scale) in sorted(channels.items()):
            r_acc = edit.add_accessor(rot.astype(np.float32).tobytes(), 5126, 'VEC4', len(rot))
            si = len(anim['samplers'])
            anim['samplers'].append({'input': t_acc, 'interpolation': 'LINEAR', 'output': r_acc})
            anim['channels'].append({'sampler': si, 'target': {'node': int(node), 'path': 'rotation'}})
            if trans is not None:
                # only emit if translation varies
                if np.max(np.abs(trans - trans[0])) > 1e-7:
                    t2 = edit.add_accessor(trans.astype(np.float32).tobytes(), 5126, 'VEC3', len(trans))
                    si = len(anim['samplers'])
                    anim['samplers'].append({'input': t_acc, 'interpolation': 'LINEAR', 'output': t2})
                    anim['channels'].append({'sampler': si, 'target': {'node': int(node), 'path': 'translation'}})
            if scale is not None:
                if np.max(np.abs(scale - np.array(rest_scale))) > 1e-4:
                    s2 = edit.add_accessor(scale.astype(np.float32).tobytes(), 5126, 'VEC3', len(scale))
                    si = len(anim['samplers'])
                    anim['samplers'].append({'input': t_acc, 'interpolation': 'LINEAR', 'output': s2})
                    anim['channels'].append({'sampler': si, 'target': {'node': int(node), 'path': 'scale'}})
        g['animations'].append(anim)

# ---------------------------------------------------------------- per-file rigging

def node_name(g, i):
    return g['nodes'][i].get('name', '') if i < len(g.get('nodes', [])) else ''

def flatten_prims(edit, pre_mat=None):
    """Collect all prims with world-baked positions/normals.
    Returns list of dicts {prim(dict reference), pos, nor, tan-or-None, node_world}."""
    g = edit.g
    world, parents, roots = world_matrices(g)
    out = []
    for ni, node in enumerate(g.get('nodes', [])):
        if 'mesh' not in node:
            continue
        mesh = g['meshes'][node['mesh']]
        w = world[ni]
        if pre_mat is not None:
            w = pre_mat @ w
        for prim in mesh.get('primitives', []):
            attrs = prim['attributes']
            pos = edit.decode(attrs['POSITION']).astype(np.float64)
            pos_w = pos @ w[:3, :3].T + w[:3, 3]
            nor = None; tan = None
            if 'NORMAL' in attrs:
                nrm = edit.decode(attrs['NORMAL']).astype(np.float64)
                nor = nrm @ w[:3, :3].T
                ln = np.linalg.norm(nor, axis=1, keepdims=True); ln[ln == 0] = 1
                nor = nor / ln
            if 'TANGENT' in attrs:
                tng = edit.decode(attrs['TANGENT']).astype(np.float64)
                t3 = tng[:, :3] @ w[:3, :3].T
                ln = np.linalg.norm(t3, axis=1, keepdims=True); ln[ln == 0] = 1
                t3 = t3 / ln
                tan = np.hstack([t3, tng[:, 3:4]]) if tng.shape[1] > 3 else t3
            out.append({'prim': prim, 'pos': pos_w, 'nor': nor, 'tan': tan, 'count': len(pos)})
    return out

def rig_unskinned(edit, quad=False, pre_mat=None, face_plus_z=False):
    g = edit.g
    prims = flatten_prims(edit, pre_mat)
    if not prims:
        raise RuntimeError('no prims')
    all_pos = np.concatenate([p['pos'] for p in prims], axis=0)
    det = detect_axes(all_pos)
    if face_plus_z:
        yaw_deg = yaw_to_face_plus_z(det)
        if quad:
            # head end sits higher than tail end along the body axis
            f = all_pos @ det['fwd_vec']
            flen = float(f.max() - f.min())
            if flen > 0:
                front = all_pos[f > f.max() - 0.33 * flen]
                back = all_pos[f < f.min() + 0.33 * flen]
                if len(front) and len(back):
                    score = float(np.percentile(front[:, 1], 98) - np.percentile(back[:, 1], 98))
                    if score < 0:
                        yaw_deg += 180.0
        yaw = math.radians(yaw_deg)
        if abs(yaw) > 1e-6:
            r = axis_angle_mat(np.array([0.0, 1.0, 0.0]), yaw)
            homog = np.eye(4); homog[:3, :3] = r
            # rotate points/normals around Y axis through bbox centre (x,z centre only)
            c = np.array([0.5 * (all_pos[:, 0].min() + all_pos[:, 0].max()), 0.0,
                          0.5 * (all_pos[:, 2].min() + all_pos[:, 2].max())])
            for p in prims:
                p['pos'] = (p['pos'] - c) @ r.T + c
                if p['nor'] is not None: p['nor'] = p['nor'] @ r.T
                if p['tan'] is not None:
                    t3 = p['tan'][:, :3] @ r.T
                    p['tan'] = np.hstack([t3, p['tan'][:, 3:4]]) if p['tan'].shape[1] > 3 else t3
            all_pos = np.concatenate([p['pos'] for p in prims], axis=0)
            # Do NOT re-detect the sign from margins (unreliable on quadrupeds):
            # after the bake the intended front is +Z by construction.
            mins2 = all_pos.min(axis=0); maxs2 = all_pos.max(axis=0)
            H2 = float(maxs2[1] - mins2[1])
            band2 = all_pos[(all_pos[:, 1] > mins2[1] + 0.3 * H2) & (all_pos[:, 1] < mins2[1] + 0.8 * H2)]
            det = {
                'mins': mins2, 'maxs': maxs2, 'H': H2, 'lat_idx': 0, 'fwd_idx': 2,
                'fwd_vec': np.array([0.0, 0.0, 1.0]), 'left_vec': np.array([1.0, 0.0, 0.0]),
                'up_vec': np.array([0.0, 1.0, 0.0]),
                'cu': float(np.median(band2[:, 0])) if len(band2) else 0.0,
                'cw': float(np.median(band2[:, 2])) if len(band2) else 0.0,
                'm_toe': 0.0, 'm_head': 0.0, 'm_shin': 0.0, 'm_footshift': 0.0,
            }
    if quad:
        bones, segs, _extra = build_quadruped(all_pos, det)
        angle_fn = lambda kind, side, t: quad_angle(kind, side)(t)
        idle_fn = lambda kind, side, t: 0.0
    else:
        bones, segs, _idx = build_humanoid(all_pos, det)
        angle_fn = lambda kind, side, t: humanoid_angle(kind, side)(t)
        idle_fn = lambda kind, side, t: humanoid_idle_angle(kind, side)(t)
    # weights per prim
    sigma = (0.11 if quad else 0.09) * det['H']
    joints_all, weights_all = compute_weights(all_pos, bones, segs, sigma)
    # build new nodes/accessors
    new_prims = []
    off = 0
    for p in prims:
        cnt = p['count']
        prim = dict(p['prim'])
        attrs = dict(prim.get('attributes', {}))
        pos_acc = edit.add_accessor(p['pos'].astype(np.float32).tobytes(), 5126, 'VEC3', cnt,
                                    mins=p['pos'].min(axis=0), maxs=p['pos'].max(axis=0))
        attrs['POSITION'] = pos_acc
        if p['nor'] is not None:
            attrs['NORMAL'] = edit.add_accessor(p['nor'].astype(np.float32).tobytes(), 5126, 'VEC3', cnt)
        if p['tan'] is not None:
            attrs['TANGENT'] = edit.add_accessor(p['tan'].astype(np.float32).tobytes(), 5126, 'VEC4', cnt) if p['tan'].shape[1] == 4 else attrs.get('TANGENT')
        j = joints_all[off:off + cnt]
        w4 = weights_all[off:off + cnt]
        attrs['JOINTS_0'] = edit.add_accessor(j.astype(np.uint16).tobytes(), 5123, 'VEC4', cnt)
        attrs['WEIGHTS_0'] = edit.add_accessor(w4.astype(np.float32).tobytes(), 5126, 'VEC4', cnt)
        prim['attributes'] = attrs
        new_prims.append(prim)
        off += cnt
    # IBMs
    ibms = []
    for b in bones:
        m = np.eye(4); m[:3, 3] = b['pos']
        ibms.append(np.linalg.inv(m))
    ibm_arr = np.array(ibms, dtype=np.float32)  # column-major per matrix
    ibm_bytes = b''.join(ibm_arr[i].T.tobytes(order='F') if False else np.array(ibms[i], dtype=np.float32).flatten(order='F').tobytes() for i in range(len(bones)))
    ibm_acc = edit.add_accessor(ibm_bytes, 5126, 'MAT4', len(bones))
    # nodes: mesh node first, then bones
    mesh_idx = len(g.get('meshes', []))
    g.setdefault('meshes', []).append({'name': '__rigged_mesh', 'primitives': new_prims})
    old_nodes = g.get('nodes', [])
    bone_node_start = 1  # new nodes array rebuilt below
    new_nodes = [{'name': '__rigged_mesh', 'mesh': mesh_idx, 'skin': 0}]
    node_of_bone = {}
    for bi, b in enumerate(bones):
        node_of_bone[bi] = len(new_nodes)
        nd = {'name': b['name']}
        if b['parent'] >= 0:
            nd['translation'] = (b['pos'] - bones[b['parent']]['pos']).tolist()
        else:
            nd['translation'] = b['pos'].tolist()
        new_nodes.append(nd)
    for bi, b in enumerate(bones):
        if b['parent'] >= 0:
            new_nodes[node_of_bone[bi]] = dict(new_nodes[node_of_bone[bi]])
            new_nodes[node_of_bone[b['parent']]].setdefault('children', []).append(node_of_bone[bi])
    g['nodes'] = new_nodes
    g['skins'] = [{'name': '__rigged_skin', 'inverseBindMatrices': ibm_acc,
                   'skeleton': node_of_bone[0],
                   'joints': [node_of_bone[i] for i in range(len(bones))]}]
    g['scenes'] = [{'name': 'Scene', 'nodes': [0, node_of_bone[0]]}]
    g['scene'] = 0
    # animations via FK over the new bone tree (world rest = T(pos))
    parents = {}
    for bi, b in enumerate(bones):
        if b['parent'] >= 0:
            parents[node_of_bone[bi]] = node_of_bone[b['parent']]
    world_rest = [None] * len(new_nodes)
    world_rest[0] = np.eye(4)
    order_b = []
    def collect(i):
        order_b.append(i)
        for c, p in parents.items():
            if p == i: collect(c)
    collect(node_of_bone[0])
    for ni in order_b:
        bi = ni - 1
        m = np.eye(4); m[:3, 3] = bones[bi]['pos']
        world_rest[ni] = m
    bone_nodes = {node_of_bone[bi]: bones[bi] for bi in range(len(bones))}
    anim_args = {
        'bone_nodes': bone_nodes, 'parents': parents, 'roots': [node_of_bone[0]],
        'world_rest': world_rest, 'nodes_count': len(new_nodes), 'det': det,
        'axis_override': {}, 'angle_fn': angle_fn, 'idle_angle_fn': idle_fn,
    }
    anim_datas = build_animations_for_edit(anim_args)
    append_animations(edit, anim_datas)
    # clean extensions that no longer apply after dequantize/copy (defensive)
    for key in ('extensionsUsed', 'extensionsRequired'):
        if key in g and isinstance(g[key], list):
            g[key] = [e for e in g[key] if e not in ('KHR_mesh_quantization', 'EXT_meshopt_compression', 'KHR_draco_mesh_compression')]
            if not g[key]: del g[key]
    info = {'det': det, 'bones': len(bones), 'verts': int(len(all_pos)), 'prims': len(new_prims),
            'face_yaw': yaw_to_face_plus_z(det)}
    return info

# ---------------------------------------------------------- already-skinned path

ROLE_PATTERNS = [
    ('thigh', re.compile(r'(thigh|upleg|upperleg)', re.I)),
    ('shin', re.compile(r'(calf|shin|lowerleg)', re.I)),
    ('foot', re.compile(r'foot', re.I)),
    ('upperarm', re.compile(r'(upper_?arm|uparm|upperarm|arm)', re.I)),
    ('forearm', re.compile(r'forearm', re.I)),
    ('hand', re.compile(r'(hand|wrist)', re.I)),
    ('hips', re.compile(r'(hips|hip|pelvis)', re.I)),
    ('spine', re.compile(r'spine', re.I)),
    ('neck', re.compile(r'neck', re.I)),
    ('head', re.compile(r'head', re.I)),
]
EXCLUDE_RE = re.compile(r'(toe|_end|end_|top_|twist|_ik|helper|offset|magnet|pole|bind|rootjoint|boneroot|charactercap|footik|handik)', re.I)

def classify_bone(name):
    low = name.lower()
    if 'left' in low or re.search(r'(^|[^a-z])l([^a-z]|$)|_l_|_l$|\.l$|left', low):
        side = 'L'
    elif 'right' in low or re.search(r'(^|[^a-z])r([^a-z]|$)|_r_|_r$|\.r$|right', low):
        side = 'R'
    else:
        side = ''
    if side == '' and '_' in low:
        m = re.search(r'_([lr])(\d|_|$)', low)
        if m: side = m.group(1).upper()
    # CC style: CC_Base_L_Thigh_04
    m = re.search(r'_([lr])_', low)
    if m: side = m.group(1).upper()
    if 'left' in low: side = 'L'
    if 'right' in low: side = 'R'
    if EXCLUDE_RE.search(name):
        return None, side
    for kind, pat in ROLE_PATTERNS:
        # order matters: check forearm/shin before arm
        pass
    # manual priority checks
    if re.search(r'forearm', low): return 'forearm', side
    if re.search(r'(thigh|upleg|upperleg)', low): return 'thigh', side
    if re.search(r'(calf|shin|lowerleg)', low): return 'shin', side
    if re.search(r'(left|right)leg', low) and 'up' not in low: return 'shin', side
    if 'foot' in low: return 'foot', side
    if re.search(r'(upper_?arm|upperarm)', low): return 'upperarm', side
    if re.search(r'(^|[^a-z])arm([^a-z]|$)|arm\d|_arm', low) and 'fore' not in low: return 'upperarm', side
    if 'hand' in low or 'wrist' in low: return 'hand', side
    if re.search(r'hips|pelvis', low) or re.search(r'_hip(_|\d|$)', low): return 'hips', side
    if 'spine' in low: return 'spine', side
    if 'neck' in low: return 'neck', side
    if 'head' in low: return 'head', side
    return None, side

def rig_skinned(edit, pre_mat=None):
    g = edit.g
    world, parents, roots = world_matrices(g)
    nodes = g.get('nodes', [])
    # depth from any root
    depth = {}
    def setdepth(i, d):
        depth[i] = d
        for c in nodes[i].get('children', []):
            setdepth(c, d + 1)
    for r in roots:
        setdepth(r, 0)
    for i in range(len(nodes)):
        depth.setdefault(i, 99)
    # candidate bones across all skins
    joint_set = []
    seen = set()
    for sk in g.get('skins', []):
        for j in sk.get('joints', []):
            if j not in seen:
                seen.add(j); joint_set.append(j)
    primaries = {}  # (kind, side) -> node idx (shallowest)
    for j in joint_set:
        name = nodes[j].get('name', '')
        kind, side = classify_bone(name)
        if kind is None: continue
        key = (kind, side if kind in ('thigh', 'shin', 'foot', 'upperarm', 'forearm', 'hand') else '')
        cur = primaries.get(key)
        if cur is None or depth[j] < depth[cur] or (depth[j] == depth[cur] and len(name) < len(nodes[cur].get('name', ''))):
            primaries[key] = j
    # need at least hips + 6 limb bones
    limb_keys = [k for k in primaries if k[0] in ('thigh', 'shin', 'foot', 'upperarm', 'forearm', 'hand')]
    if ('hips', '') not in primaries or len(limb_keys) < 6:
        raise RuntimeError(f'too few matched bones: {sorted(primaries.keys())}')
    # facing detection from bind positions baked by mesh node world
    prims = flatten_prims(edit, pre_mat)
    all_pos = np.concatenate([p['pos'] for p in prims], axis=0) if prims else np.zeros((1, 3))
    det = detect_axes(all_pos)
    def pivot(j):
        return world[j][:3, 3].copy()
    # Authoritative forward for skinned rigs: foot -> toe bone direction.
    toe_vecs = []
    for (kind, side), j in primaries.items():
        if kind != 'foot':
            continue
        side_re = side
        for tj in joint_set:
            tn = nodes[tj].get('name', '')
            if 'toe' not in tn.lower() or 'end' in tn.lower():
                continue
            _, tside = classify_bone(tn)
            if side_re and tside and tside != side_re:
                continue
            v = pivot(tj) - pivot(j)
            v[1] = 0
            if np.linalg.norm(v) > 1e-6:
                toe_vecs.append(v / np.linalg.norm(v))
            break
    if toe_vecs:
        tf = np.mean(toe_vecs, axis=0)
        if np.linalg.norm(tf) > 1e-6:
            tf = tf / np.linalg.norm(tf)
            if float(tf @ det['fwd_vec']) < 0:
                det['fwd_vec'] = -det['fwd_vec']
                det['left_vec'] = np.cross(det['up_vec'], det['fwd_vec'])
                band = all_pos[(all_pos[:, 1] > det['mins'][1] + 0.38 * det['H']) & (all_pos[:, 1] < det['mins'][1] + 0.78 * det['H'])]
                if len(band) >= 10:
                    det['cu'] = float(np.median(band @ det['left_vec']))
                    det['cw'] = float(np.median(band @ det['fwd_vec']))
    # bone info for FK: pos = pivot, end = descendant end pivot
    def pivot(j):
        return world[j][:3, 3].copy()
    def end_pivot(kind, side):
        target = primaries.get(('foot' if kind in ('thigh', 'shin') else 'hand', side))
        if target is None:
            target = primaries.get((kind, side))
        return pivot(target) if target is not None else None
    bone_nodes = {}
    mapping = {}
    for (kind, side), j in sorted(primaries.items()):
        if kind in ('hips', 'spine', 'neck', 'head'):
            # segment end: child primary pivot or pivot+up
            ep = None
            if kind == 'hips':
                sp = primaries.get(('spine', ''))
                ep = pivot(sp) if sp is not None else pivot(j) + np.array([0, 0.15 * det['H'], 0])
            elif kind == 'spine':
                nk = primaries.get(('neck', ''))
                ep = pivot(nk) if nk is not None else pivot(j) + np.array([0, 0.15 * det['H'], 0])
            elif kind == 'neck':
                hd = primaries.get(('head', ''))
                ep = pivot(hd) if hd is not None else pivot(j) + np.array([0, 0.08 * det['H'], 0])
            else:
                ep = pivot(j) + np.array([0, 0.10 * det['H'], 0])
            bone_nodes[j] = {'kind': kind, 'side': side, 'pos': pivot(j), 'end': ep}
            mapping[(kind, side)] = nodes[j].get('name', '')
        else:
            ep = end_pivot(kind, side)
            if ep is None: continue
            if np.linalg.norm(ep - pivot(j)) < 1e-6:
                ep = pivot(j) + np.array([0, -0.1, 0])
            bone_nodes[j] = {'kind': kind, 'side': side, 'pos': pivot(j), 'end': ep}
            mapping[(kind, side)] = nodes[j].get('name', '')
    anim_args = {
        'bone_nodes': bone_nodes, 'parents': parents, 'roots': roots,
        'world_rest': world, 'nodes_count': len(nodes), 'det': det,
        'axis_override': {},
        'angle_fn': lambda kind, side, t: humanoid_angle(kind, side)(t),
        'idle_angle_fn': lambda kind, side, t: humanoid_idle_angle(kind, side)(t),
    }
    anim_datas = build_animations_for_edit(anim_args)
    append_animations(edit, anim_datas)
    return {'det': det, 'mapping': mapping, 'verts': int(len(all_pos)), 'face_yaw': yaw_to_face_plus_z(det)}

# ---------------------------------------------------------------- CLI pipeline

def run_cli(*args):
    cmd = [NODE, CLI, *args]
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=600)
    if r.returncode != 0:
        raise RuntimeError(f"gltf-transform {' '.join(args)} failed:\n{r.stdout[-1500:]}\n{r.stderr[-1500:]}")
    return r.stdout

def process_file(rel_dir, fname, quad=False, face_plus_z=False, dry=False):
    src = os.path.join(MODELS, rel_dir, fname)
    tag = re.sub(r'[^A-Za-z0-9]+', '_', fname)
    tmp_in = os.path.join(TMP, tag + '_copy.glb')
    tmp_deq = os.path.join(TMP, tag + '_deq.glb')
    tmp_rig = os.path.join(TMP, tag + '_rig.glb')
    tmp_prune = os.path.join(TMP, tag + '_prune.glb')
    os.makedirs(TMP, exist_ok=True)
    run_cli('copy', src, tmp_in)
    run_cli('dequantize', tmp_in, tmp_deq)
    g, bin_data = read_glb(tmp_deq)
    edit = GlbEditor(g, bin_data)
    pre_mat = None
    if fname in PRE_ROTATE_X:
        pre_mat = np.eye(4)
        pre_mat[:3, :3] = axis_angle_mat(np.array([1.0, 0, 0]), math.radians(PRE_ROTATE_X[fname]))
    skinned = bool(g.get('skins'))
    # count prims/verts before
    before_prims = []
    for m in g.get('meshes', []):
        for p in m.get('primitives', []):
            before_prims.append(g['accessors'][p['attributes']['POSITION']]['count'])
    if skinned:
        info = rig_skinned(edit, pre_mat)
        method = 'clips-added'
    else:
        info = rig_unskinned(edit, quad=quad, pre_mat=pre_mat, face_plus_z=face_plus_z)
        method = 'rigged-from-scratch'
    write_glb(tmp_rig, edit.g, bytes(edit.bin))
    run_cli('prune', tmp_rig, tmp_prune)
    # verify counts
    g2 = json.loads(open(tmp_prune, 'rb').read()[20:20 + struct.unpack('<I', open(tmp_prune, 'rb').read()[12:16])[0]])
    anims = [a.get('name') for a in g2.get('animations', [])]
    assert 'Walk' in anims and 'Idle' in anims, f'missing clips: {anims}'
    assert g2.get('skins'), 'missing skin'
    if not skinned:
        total_v = 0
        for m in g2.get('meshes', []):
            for p in m.get('primitives', []):
                assert 'JOINTS_0' in p['attributes'] and 'WEIGHTS_0' in p['attributes'], 'missing skin attrs'
                total_v += g2['accessors'][p['attributes']['POSITION']]['count']
        assert total_v == sum(before_prims), f'vert count changed {total_v} != {sum(before_prims)}'
    if dry:
        return method, info, tmp_prune
    # backup then meshopt-compress into place
    os.makedirs(BACKUP, exist_ok=True)
    backup = os.path.join(BACKUP, f'{rel_dir}-{fname}')
    if not os.path.exists(backup):
        shutil.copy2(src, backup)
    out_new = os.path.join(TMP, tag + '_final.glb')
    run_cli('meshopt', tmp_prune, out_new)
    shutil.copy2(out_new, src)
    # final verify
    gf, _ = read_glb(src)
    anims_f = [a.get('name') for a in gf.get('animations', [])]
    assert 'Walk' in anims_f and 'Idle' in anims_f and gf.get('skins'), 'final verify failed'
    return method, info, src

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--only', default=None, help='single filename')
    ap.add_argument('--animals', action='store_true')
    ap.add_argument('--dry', action='store_true', help='rig to temp only, do not overwrite')
    args = ap.parse_args()
    targets = []
    cdir = os.path.join(MODELS, '02-characters')
    for f in sorted(os.listdir(cdir)):
        if f.endswith('.glb') and f not in SKIP_FILES:
            if args.only and f != args.only: continue
            targets.append(('02-characters', f, False, False))
    if args.animals or args.only:
        adir = os.path.join(MODELS, '03-animals')
        for f in sorted(os.listdir(adir)):
            if f.endswith('.glb') and f not in ('bull.glb',):
                if args.only and f != args.only: continue
                targets.append(('03-animals', f, True, True))
    results = []
    for rel_dir, fname, quad, fpz in targets:
        try:
            method, info, out = process_file(rel_dir, fname, quad=quad, face_plus_z=fpz, dry=args.dry)
            det = info['det']
            extra = ''
            if 'mapping' in info:
                extra = ' bones=' + ', '.join(f'{k[0]}{k[1]}:{v}' for k, v in sorted(info['mapping'].items()))
            print(f"OK {fname} | {method} | verts={info['verts']} | faceYaw={info['face_yaw']:.0f}deg | fwd={det['fwd_vec'].tolist()} toe={det.get('m_toe',0):.3f} shin={det.get('m_shin',0):.3f} shift={det.get('m_footshift',0):.3f} head={det.get('m_head',0):.3f}{extra}")
            results.append((fname, method, info.get('face_yaw')))
        except Exception as e:
            print(f'FAIL {fname} | {type(e).__name__}: {e}')
            results.append((fname, 'FAILED', str(e)))
    print('\n=== summary ===')
    for r in results:
        print(r)
    if any(r[1] == 'FAILED' for r in results):
        sys.exit(1)

if __name__ == '__main__':
    main()
