// GLB utilities that run entirely on the user's device: inspection, thumbnails, format export,
// and optional game-ready copies. Originals are never modified.

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { OBJExporter } from 'three/examples/jsm/exporters/OBJExporter.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { MeshoptSimplifier } from 'meshoptimizer';

export async function loadGlb(blob: Blob): Promise<THREE.Group> {
  const buf = await blob.arrayBuffer();
  const gltf = await new GLTFLoader().parseAsync(buf, '');
  return gltf.scene;
}

export interface TextureInfo {
  slot: string;
  width: number;
  height: number;
}
export interface ModelInfo {
  triangles: number;
  vertices: number;
  meshes: number;
  materials: number;
  textures: TextureInfo[];
  size: THREE.Vector3;
}

const SLOTS = ['map', 'normalMap', 'metalnessMap', 'roughnessMap', 'aoMap', 'emissiveMap'] as const;
const SLOT_LABEL: Record<string, string> = {
  map: 'Base color',
  normalMap: 'Normal',
  metalnessMap: 'Metallic',
  roughnessMap: 'Roughness',
  aoMap: 'Occlusion',
  emissiveMap: 'Emissive',
};

export function inspect(root: THREE.Object3D): ModelInfo {
  let triangles = 0,
    vertices = 0,
    meshes = 0;
  const mats = new Set<THREE.Material>();
  const tex = new Map<string, TextureInfo>();
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    meshes++;
    const g = m.geometry;
    vertices += g.attributes.position.count;
    triangles += (g.index ? g.index.count : g.attributes.position.count) / 3;
    for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
      mats.add(mat);
      for (const s of SLOTS) {
        const t = (mat as any)[s] as THREE.Texture | null;
        const img = t?.image as { width?: number; height?: number } | undefined;
        if (t && img?.width) {
          // metallic and roughness often share one texture in glTF
          const key = `${t.uuid}:${s}`;
          tex.set(key, { slot: SLOT_LABEL[s], width: img.width, height: img.height ?? img.width });
        }
      }
    }
  });
  const size = new THREE.Box3().setFromObject(root).getSize(new THREE.Vector3());
  return { triangles: Math.round(triangles), vertices, meshes, materials: mats.size, textures: [...tex.values()], size };
}

/** Render a square PNG thumbnail of a model (used for the library). */
export async function thumbnail(blob: Blob, px = 384): Promise<string> {
  const scene = new THREE.Scene();
  const root = await loadGlb(blob);
  frame(root);
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh && !m.geometry.attributes.normal) m.geometry.computeVertexNormals();
  });
  scene.add(root);
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setSize(px, px, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  const cam = new THREE.PerspectiveCamera(30, 1, 0.01, 100);
  cam.position.set(2.1, 1.3, 2.9);
  cam.lookAt(0, 0, 0);
  renderer.render(scene, cam);
  const url = renderer.domElement.toDataURL('image/webp', 0.85);
  pmrem.dispose();
  renderer.dispose();
  disposeTree(root);
  return url;
}

/** Center at origin, scale so the largest side is 1.6 units, rest on nothing (centered). */
export function frame(root: THREE.Object3D) {
  const box = new THREE.Box3().setFromObject(root);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const s = 1.6 / Math.max(size.x, size.y, size.z, 1e-6);
  root.position.sub(center.multiplyScalar(s));
  root.scale.setScalar(s);
}

export function disposeTree(root: THREE.Object3D) {
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    m.geometry.dispose();
    for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
      for (const s of SLOTS) (mat as any)[s]?.dispose?.();
      mat.dispose();
    }
  });
}

export async function exportAs(glb: Blob, format: 'glb' | 'gltf' | 'obj'): Promise<Blob> {
  if (format === 'glb') return glb;
  const root = await loadGlb(glb);
  if (format === 'obj') {
    // OBJ carries geometry and UVs only; textures are offered as separate PNG files.
    const text = new OBJExporter().parse(root);
    return new Blob([text], { type: 'text/plain' });
  }
  const json = await new GLTFExporter().parseAsync(root, { binary: false, embedImages: true });
  return new Blob([JSON.stringify(json)], { type: 'model/gltf+json' });
}

/** Extract every texture map as a PNG (for OBJ workflows and texture downloads). */
export async function extractTextures(glb: Blob, maxSize?: number): Promise<{ name: string; blob: Blob }[]> {
  const root = await loadGlb(glb);
  const out: { name: string; blob: Blob }[] = [];
  const seen = new Set<string>();
  const tasks: Promise<void>[] = [];
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
      for (const s of SLOTS) {
        const t = (mat as any)[s] as THREE.Texture | null;
        if (!t || seen.has(t.uuid)) continue;
        seen.add(t.uuid);
        const name = s === 'map' ? 'basecolor' : s === 'metalnessMap' || s === 'roughnessMap' ? 'metallic_roughness' : s.replace('Map', '');
        tasks.push(imageToPng(t.image, maxSize).then((blob) => void out.push({ name, blob })));
      }
    }
  });
  await Promise.all(tasks);
  disposeTree(root);
  return out;
}

async function imageToPng(img: CanvasImageSource & { width: number; height: number }, maxSize?: number): Promise<Blob> {
  const scale = maxSize ? Math.min(1, maxSize / Math.max(img.width, img.height)) : 1;
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * scale);
  c.height = Math.round(img.height * scale);
  c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('PNG encode failed'))), 'image/png'));
}

export interface OptimizeOptions {
  targetTriangles: number;
  maxTexture?: number; // e.g. 1024 for Roblox
  weld: boolean; // merge duplicate vertices before simplifying
}

/**
 * Make a separate, lighter copy: mesh decimation (meshoptimizer, UV/attribute aware: only the index buffer
 * changes, so existing textures still map correctly) and optional texture downscaling.
 * This is decimation, not retopology.
 */
export async function optimize(glb: Blob, opt: OptimizeOptions): Promise<{ glb: Blob; triangles: number }> {
  await MeshoptSimplifier.ready;
  const root = await loadGlb(glb);
  const before = inspect(root).triangles;
  const ratio = Math.min(1, opt.targetTriangles / Math.max(before, 1));
  let total = 0;
  const resized = new Map<string, THREE.Texture>();
  const jobs: Promise<void>[] = [];
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    let g = m.geometry;
    if (!g.index) {
      const idx = new Uint32Array(g.attributes.position.count).map((_, i) => i);
      g.setIndex(new THREE.BufferAttribute(idx, 1));
    }
    if (ratio < 1) {
      const pa = g.attributes.position;
      const pos = new Float32Array(pa.count * 3);
      for (let i = 0; i < pa.count; i++) {
        pos[i * 3] = pa.getX(i);
        pos[i * 3 + 1] = pa.getY(i);
        pos[i * 3 + 2] = pa.getZ(i);
      }
      const indices = new Uint32Array(g.index!.array);
      const target = Math.max(3, Math.floor((indices.length * ratio) / 3) * 3);
      const [res] = MeshoptSimplifier.simplify(indices, pos, 3, target, 0.05, opt.weld ? [] : ['LockBorder']);
      g.setIndex(new THREE.BufferAttribute(res, 1));
      g = m.geometry;
    }
    g.computeVertexNormals();
    total += g.index!.count / 3;
    if (opt.maxTexture) {
      for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
        for (const s of SLOTS) {
          const t = (mat as any)[s] as THREE.Texture | null;
          if (!t?.image) continue;
          const img = t.image as { width: number; height: number };
          if (Math.max(img.width, img.height) <= opt.maxTexture) continue;
          if (resized.has(t.uuid)) {
            (mat as any)[s] = resized.get(t.uuid);
            continue;
          }
          jobs.push(
            imageToPng(t.image, opt.maxTexture).then(async (png) => {
              const bmp = await createImageBitmap(png);
              const nt = t.clone();
              nt.image = bmp;
              nt.needsUpdate = true;
              resized.set(t.uuid, nt);
              (mat as any)[s] = nt;
            }),
          );
        }
      }
    }
  });
  await Promise.all(jobs);
  const out = (await new GLTFExporter().parseAsync(root, { binary: true })) as ArrayBuffer;
  disposeTree(root);
  return { glb: new Blob([out], { type: 'model/gltf-binary' }), triangles: Math.round(total) };
}

export const ROBLOX = { maxTriangles: 20000, maxTexture: 1024 };

export function fmtBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 ** 2).toFixed(1)} MB`;
}
