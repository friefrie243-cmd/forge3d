"""Fast image-projection colouring for Hunyuan3D shapes (no AI model, runs in a few seconds on CPU).

The reference image is projected onto the mesh from the view it was taken from. That view is found
automatically by matching the mesh silhouette against the image's alpha mask from several directions.
Each vertex takes the colour at its projected position; surfaces the photo cannot see (back, sides)
receive the colour of the matching front pixel (mirror assumption) and areas outside the object's
outline are filled from the nearest object pixel. Output is per-vertex colour (glTF COLOR_0).

This is a fast preview colouring, not Hunyuan3D-Paint: no PBR maps, no invented detail for unseen sides.
"""

import numpy as np

RES = 256


def _rotations():
    """Candidate camera views: rotations about the vertical (Y) axis, with and without a left-right flip."""
    out = []
    for deg in (0, 90, 180, 270):
        t = np.deg2rad(deg)
        c, s = np.cos(t), np.sin(t)
        R = np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]], dtype=np.float64)
        out.append((deg, False, R))
        out.append((deg, True, np.diag([-1.0, 1.0, 1.0]) @ R))
    return out


def _mask_bbox(mask):
    ys, xs = np.nonzero(mask)
    return xs.min(), xs.max(), ys.min(), ys.max()


def _project(verts, R, img_box, mesh_box_xy):
    """Orthographic projection of verts (after rotation R) into image pixel coords, fitted to img_box."""
    p = verts @ R.T
    x, y = p[:, 0], -p[:, 1]  # image y grows downward
    mx0, mx1, my0, my1 = mesh_box_xy(x, y)
    ix0, ix1, iy0, iy1 = img_box
    # uniform scale from the larger extent so proportions are kept
    sx = (ix1 - ix0) / max(mx1 - mx0, 1e-6)
    sy = (iy1 - iy0) / max(my1 - my0, 1e-6)
    sc = min(sx, sy) if abs(sx - sy) / max(sx, sy) > 0.15 else (sx + sy) / 2
    cx_m, cy_m = (mx0 + mx1) / 2, (my0 + my1) / 2
    cx_i, cy_i = (ix0 + ix1) / 2, (iy0 + iy1) / 2
    return (x - cx_m) * sc + cx_i, (y - cy_m) * sc + cy_i


def _silhouette(u, v, faces, shape):
    import cv2
    m = np.zeros(shape, np.uint8)
    pts = np.stack([u, v], 1)
    tri = np.round(pts[faces] * 4).astype(np.int32)  # 2 bits of sub-pixel precision
    cv2.fillPoly(m, list(tri), 1, lineType=cv2.LINE_8, shift=2)
    return m


def _bbox_fn(x, y):
    return x.min(), x.max(), y.min(), y.max()


def find_view(verts, faces, alpha_small):
    """Return (rotation, iou, label) of the candidate view whose silhouette best matches the image mask."""
    import cv2
    box = _mask_bbox(alpha_small)
    # subsample faces for speed
    f = faces if len(faces) <= 60000 else faces[np.random.default_rng(0).choice(len(faces), 60000, replace=False)]
    scored = []
    for deg, flip, R in _rotations():
        u, v = _project(verts, R, box, _bbox_fn)
        sil = _silhouette(u, v, f, alpha_small.shape)
        sil = cv2.dilate(sil, np.ones((3, 3), np.uint8))
        inter = np.logical_and(sil, alpha_small).sum()
        union = np.logical_or(sil, alpha_small).sum()
        scored.append((inter / max(union, 1), deg, flip, R))
    best_iou = max(x[0] for x in scored)
    # Hunyuan3D's own convention is the 0 degree view (checked against Tencent's paired examples). Some
    # views have identical silhouettes (front vs mirrored back), so prefer the canonical order on near ties.
    order = [(0, False), (90, False), (270, False), (180, False), (0, True), (90, True), (270, True), (180, True)]
    for deg, flip in order:
        for iou, d, fl, R in scored:
            if d == deg and fl == flip and iou >= best_iou - 0.02:
                return R, iou, f'{deg}deg{" mirrored" if flip else ""}'
    iou, d, fl, R = max(scored, key=lambda x: x[0])
    return R, iou, f'{d}deg{" mirrored" if fl else ""}'


def colorize(mesh, image_rgba):
    """Add per-vertex colours to a trimesh.Trimesh from an RGBA PIL image (alpha = object mask).

    Returns (mesh, info dict).
    """
    import cv2
    from PIL import Image

    img = np.asarray(image_rgba.convert('RGBA'))
    rgb = img[..., :3].astype(np.uint8)
    alpha = img[..., 3] > 127
    if alpha.sum() < 50:
        alpha = np.ones(alpha.shape, bool)

    # alignment on a small copy of the mask
    h, w = alpha.shape
    s = RES / max(h, w)
    small = cv2.resize(alpha.astype(np.uint8), (max(1, round(w * s)), max(1, round(h * s))), interpolation=cv2.INTER_NEAREST)
    verts = np.asarray(mesh.vertices, dtype=np.float64)
    faces = np.asarray(mesh.faces)
    R, iou, label = find_view(verts, faces, small)

    # fill background pixels with the nearest object colour so off-outline samples stay on-object
    inv = (~alpha).astype(np.uint8)
    _, labels = cv2.distanceTransformWithLabels(inv, cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_PIXEL)
    ys, xs = np.nonzero(alpha)
    # label ids of the zero (object) pixels, mapped to their coordinates
    lab_of_obj = labels[ys, xs]
    lut_y = np.zeros(labels.max() + 1, np.int64)
    lut_x = np.zeros(labels.max() + 1, np.int64)
    lut_y[lab_of_obj] = ys
    lut_x[lab_of_obj] = xs
    near_y = lut_y[labels]
    near_x = lut_x[labels]
    filled = rgb[near_y, near_x]
    filled[alpha] = rgb[alpha]
    # soften the image a little so single noisy pixels don't dominate small triangles
    filled = cv2.GaussianBlur(filled, (3, 3), 0)

    box = _mask_bbox(alpha)
    u, v = _project(verts, R, box, _bbox_fn)
    ui = np.clip(np.round(u).astype(np.int64), 0, w - 1)
    vi = np.clip(np.round(v).astype(np.int64), 0, h - 1)
    sharp = filled[vi, ui].astype(np.float32)
    # Surfaces the photo cannot see get a heavily blurred version of the colours at the same spot, so
    # the back keeps the object's palette without duplicating front details (eyes, text, logos).
    k = max(15, (max(h, w) // 12) | 1)
    soft = cv2.GaussianBlur(filled, (k, k), 0)[vi, ui].astype(np.float32)
    n = np.asarray(mesh.vertex_normals) @ R.T
    facing = n[:, 2]
    wgt = np.clip((0.25 - facing) / 0.5, 0.0, 1.0)[:, None]  # 0 = faces the camera, 1 = faces away
    cols = np.clip(sharp * (1 - wgt) + soft * wgt * 0.95, 0, 255).astype(np.uint8)

    rgba = np.concatenate([cols, np.full((len(cols), 1), 255, np.uint8)], 1)
    mesh.visual.vertex_colors = rgba
    return mesh, {'view': label, 'iou': round(float(iou), 3)}


def export_glb(mesh):
    """Export a vertex-coloured mesh as GLB with an explicit non-metallic PBR material.

    trimesh writes no material for vertex colours, and glTF's default material is fully metallic,
    which renders dark in three.js and Blender.
    """
    import io
    import json
    import struct

    buf = io.BytesIO()
    mesh.export(buf, file_type='glb')
    b = buf.getvalue()
    jlen = struct.unpack('<I', b[12:16])[0]
    j = json.loads(b[20:20 + jlen])
    rest = b[20 + jlen:]
    j['materials'] = [{
        'name': 'image_projection',
        'pbrMetallicRoughness': {'baseColorFactor': [1, 1, 1, 1], 'metallicFactor': 0.0, 'roughnessFactor': 0.85},
    }]
    for m in j.get('meshes', []):
        for prim in m.get('primitives', []):
            prim['material'] = 0
    js = json.dumps(j, separators=(',', ':')).encode()
    js += b' ' * ((4 - len(js) % 4) % 4)
    out = struct.pack('<4sII', b'glTF', 2, 12 + 8 + len(js) + len(rest)) + struct.pack('<I4s', len(js), b'JSON') + js + rest
    return out
