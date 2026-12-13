import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { disposeTree, frame, inspect, loadGlb, type ModelInfo } from '../lib/model';

type Look = 'lit' | 'clay' | 'basecolor' | 'normals' | 'metallic' | 'roughness';
type Light = 'studio' | 'sun' | 'neutral' | 'night';

const LOOKS: { id: Look; label: string }[] = [
  { id: 'lit', label: 'Lit' },
  { id: 'clay', label: 'Clay' },
  { id: 'basecolor', label: 'Base color' },
  { id: 'metallic', label: 'Metallic' },
  { id: 'roughness', label: 'Roughness' },
  { id: 'normals', label: 'Normals' },
];
const LIGHTS: { id: Light; label: string }[] = [
  { id: 'studio', label: 'Studio' },
  { id: 'sun', label: 'Sun' },
  { id: 'neutral', label: 'Flat' },
  { id: 'night', label: 'Rim' },
];
const VIEWS = { '3/4': [2.1, 1.3, 2.9], Front: [0, 0.25, 3.7], Side: [3.7, 0.25, 0], Top: [0, 3.7, 0.001], Back: [0, 0.25, -3.7] } as const;

interface Ctx {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  grid: THREE.Group;
  lights: THREE.Group;
  env: THREE.Texture;
  root?: THREE.Group;
  originals: Map<THREE.Mesh, THREE.Material | THREE.Material[]>;
  frameReq: number;
}

export function Viewer({ glb, onInfo, compact }: { glb: Blob | null; onInfo?: (i: ModelInfo | null) => void; compact?: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const shell = useRef<HTMLDivElement>(null);
  const ctx = useRef<Ctx | null>(null);
  const [look, setLook] = useState<Look>('lit');
  const [light, setLight] = useState<Light>('studio');
  const [exposure, setExposure] = useState(1);
  const [wire, setWire] = useState(false);
  const [grid, setGrid] = useState(true);
  const [autoRotate, setAutoRotate] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasMaps, setHasMaps] = useState<Record<string, boolean>>({});

  // one-time renderer setup
  useEffect(() => {
    const el = host.current!;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(32, 1, 0.01, 100);
    camera.position.set(...VIEWS['3/4']);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance = 0.3;
    controls.maxDistance = 12;
    controls.screenSpacePanning = true;
    const pmrem = new THREE.PMREMGenerator(renderer);
    const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
    const gridG = new THREE.Group();
    const g1 = new THREE.GridHelper(6, 24, 0x3a3f4b, 0x23272f);
    (g1.material as THREE.Material).transparent = true;
    (g1.material as THREE.Material).opacity = 0.7;
    const ground = new THREE.Mesh(new THREE.CircleGeometry(3, 64), new THREE.ShadowMaterial({ opacity: 0.28 }));
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    gridG.add(g1, ground);
    gridG.position.y = -0.8;
    scene.add(gridG);
    const lights = new THREE.Group();
    scene.add(lights);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const c: Ctx = { renderer, scene, camera, controls, grid: gridG, lights, env, originals: new Map(), frameReq: 0 };
    ctx.current = c;
    const resize = () => {
      const { clientWidth: w, clientHeight: h } = el;
      renderer.setSize(w, h, false);
      camera.aspect = w / Math.max(h, 1);
      camera.updateProjectionMatrix();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();
    const loop = () => {
      c.frameReq = requestAnimationFrame(loop);
      controls.update();
      renderer.render(scene, camera);
    };
    loop();
    return () => {
      cancelAnimationFrame(c.frameReq);
      ro.disconnect();
      if (c.root) disposeTree(c.root);
      env.dispose();
      renderer.dispose();
      el.removeChild(renderer.domElement);
      ctx.current = null;
    };
  }, []);

  // load model
  useEffect(() => {
    const c = ctx.current!;
    let cancelled = false;
    if (c.root) {
      c.scene.remove(c.root);
      disposeTree(c.root);
      c.root = undefined;
      c.originals.clear();
    }
    setError(null);
    onInfo?.(null);
    if (!glb) return;
    setLoading(true);
    loadGlb(glb)
      .then((root) => {
        if (cancelled) return disposeTree(root);
        const info = inspect(root);
        frame(root);
        const box = new THREE.Box3().setFromObject(root);
        c.grid.position.y = box.min.y - 0.002;
        const maps: Record<string, boolean> = {};
        root.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh) return;
          m.castShadow = true;
          if (!m.geometry.attributes.normal) m.geometry.computeVertexNormals();
          c.originals.set(m, m.material);
          const mat = (Array.isArray(m.material) ? m.material[0] : m.material) as THREE.MeshStandardMaterial;
          if (mat.map) maps.basecolor = true;
          if (mat.metalnessMap) maps.metallic = true;
          if (mat.roughnessMap) maps.roughness = true;
        });
        setHasMaps(maps);
        c.root = root;
        c.scene.add(root);
        onInfo?.(info);
        resetCamera();
      })
      .catch((e) => !cancelled && setError(`Could not open this model: ${e?.message ?? e}`))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [glb]);

  // materials / look
  useEffect(() => {
    const c = ctx.current!;
    if (!c.root) return;
    for (const [mesh, orig] of c.originals) {
      const src = (Array.isArray(orig) ? orig[0] : orig) as THREE.MeshStandardMaterial;
      if (mesh.material !== orig) {
        const cur = mesh.material as THREE.Material;
        if (!Array.isArray(cur)) cur.dispose();
      }
      let m: THREE.Material | THREE.Material[] = orig;
      if (look === 'clay') m = new THREE.MeshStandardMaterial({ color: 0xc9c4ba, roughness: 0.75, metalness: 0 });
      else if (look === 'normals') m = new THREE.MeshNormalMaterial();
      else if (look === 'basecolor') m = new THREE.MeshBasicMaterial({ map: src.map ?? null, color: src.map ? 0xffffff : src.color, vertexColors: src.vertexColors });
      else if (look === 'metallic' || look === 'roughness') {
        // glTF packs metallic in B and roughness in G of one texture; show the requested channel as grayscale
        const tex = look === 'metallic' ? src.metalnessMap : src.roughnessMap;
        const ch = look === 'metallic' ? 'b' : 'g';
        const mat = new THREE.ShaderMaterial({
          uniforms: { t: { value: tex }, v: { value: look === 'metallic' ? src.metalness : src.roughness } },
          vertexShader: 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
          fragmentShader: `uniform sampler2D t; uniform float v; varying vec2 vUv; void main(){ float x = ${tex ? `texture2D(t, vUv).${ch} * v` : 'v'}; gl_FragColor=vec4(vec3(x),1.0); }`,
        });
        m = mat;
      }
      mesh.material = m;
    }
    applyWire(c, wire);
  }, [look, glb, wire]);

  useEffect(() => {
    const c = ctx.current!;
    c.lights.clear();
    c.scene.environment = null;
    const add = (l: THREE.Light) => c.lights.add(l);
    if (light === 'studio') {
      c.scene.environment = c.env;
      const key = new THREE.DirectionalLight(0xffffff, 1.2);
      key.position.set(2, 3, 2);
      key.castShadow = true;
      key.shadow.mapSize.set(1024, 1024);
      add(key);
    } else if (light === 'sun') {
      add(new THREE.HemisphereLight(0xdfe8ff, 0x3b3226, 0.9));
      const sun = new THREE.DirectionalLight(0xfff1dc, 2.4);
      sun.position.set(3, 4, 1.5);
      sun.castShadow = true;
      sun.shadow.mapSize.set(1024, 1024);
      add(sun);
    } else if (light === 'neutral') {
      add(new THREE.AmbientLight(0xffffff, 2.2));
    } else {
      c.scene.environment = c.env;
      c.renderer.toneMappingExposure = 0.35;
      const rim = new THREE.DirectionalLight(0x9bc4ff, 3);
      rim.position.set(-2.5, 1.5, -3);
      const fill = new THREE.DirectionalLight(0xff8a4c, 1.2);
      fill.position.set(2, 0.5, 2);
      add(rim);
      add(fill);
    }
    c.renderer.toneMappingExposure = (light === 'night' ? 0.45 : 1) * exposure;
  }, [light, exposure]);

  useEffect(() => {
    ctx.current!.grid.visible = grid;
  }, [grid]);
  useEffect(() => {
    const c = ctx.current!;
    c.controls.autoRotate = autoRotate;
    c.controls.autoRotateSpeed = 1.2;
  }, [autoRotate]);

  function applyWire(c: Ctx, on: boolean) {
    c.root?.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      for (const mat of Array.isArray(m.material) ? m.material : [m.material]) (mat as any).wireframe = on;
    });
  }

  function setView(p: readonly number[]) {
    const c = ctx.current!;
    c.camera.position.set(p[0], p[1], p[2]);
    c.controls.target.set(0, 0, 0);
    c.controls.update();
  }
  function resetCamera() {
    setView(VIEWS['3/4']);
  }
  function fullscreen() {
    const el = shell.current!;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => undefined);
    else el.requestFullscreen?.().catch(() => undefined);
  }

  return (
    <div className={`viewer ${compact ? 'compact' : ''}`} ref={shell}>
      <div className="viewer-canvas" ref={host} />
      {!glb && !loading && <div className="viewer-empty">Your model appears here</div>}
      {loading && <div className="viewer-empty"><span className="spinner" /> Loading model</div>}
      {error && <div className="viewer-empty error">{error}</div>}
      {glb && !compact && (
        <>
          <div className="viewer-bar top">
            <div className="seg" role="group" aria-label="Material view">
              {LOOKS.filter((l) => !['basecolor', 'metallic', 'roughness'].includes(l.id) || hasMaps[l.id]).map((l) => (
                <button key={l.id} className={look === l.id ? 'on' : ''} onClick={() => setLook(l.id)}>{l.label}</button>
              ))}
            </div>
          </div>
          <div className="viewer-bar bottom">
            <div className="seg" role="group" aria-label="Camera">
              {Object.entries(VIEWS).map(([k, v]) => (
                <button key={k} onClick={() => setView(v)}>{k}</button>
              ))}
              <button onClick={resetCamera} title="Reset camera">Reset</button>
            </div>
            <div className="seg" role="group" aria-label="Lighting">
              {LIGHTS.map((l) => (
                <button key={l.id} className={light === l.id ? 'on' : ''} onClick={() => setLight(l.id)}>{l.label}</button>
              ))}
            </div>
            <label className="exposure" title="Exposure">
              <span>Exposure</span>
              <input type="range" min={0.3} max={2.2} step={0.05} value={exposure} onChange={(e) => setExposure(+e.target.value)} />
            </label>
            <div className="seg">
              <button className={wire ? 'on' : ''} onClick={() => setWire(!wire)}>Wireframe</button>
              <button className={grid ? 'on' : ''} onClick={() => setGrid(!grid)}>Grid</button>
              <button className={autoRotate ? 'on' : ''} onClick={() => setAutoRotate(!autoRotate)}>Spin</button>
              <button onClick={fullscreen} aria-label="Fullscreen">⛶</button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
