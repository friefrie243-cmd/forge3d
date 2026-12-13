// Generation on this PC's NVIDIA GPU (Windows app only). The Rust side starts the bundled Python generator
// on demand; this client streams its real progress (model loading, each diffusion step, mesh cleanup) and
// stops the process afterwards so the GPU is released.

import { invoke } from '@tauri-apps/api/core';
import type { Engine, GenerationResult, GenerationSettings, JobUpdate } from './types';
import { SpaceError } from './hunyuanSpace';
import { settingsStore } from '../lib/settings';

let idleTimer: ReturnType<typeof setTimeout> | undefined;
let starting: Promise<number> | null = null;
let busy = false;
const KEEP_LOADED_MS = 5 * 60 * 1000;
const PREWARM_IDLE_MS = 10 * 60 * 1000;

export async function stopLocalGenerator() {
  clearTimeout(idleTimer);
  idleTimer = undefined;
  starting = null;
  try {
    await invoke('local_stop');
  } catch {
    /* not running */
  }
}

/** Start (or reuse) the generator process. Concurrent callers share one start. */
function startGenerator(): Promise<number> {
  if (!starting) {
    starting = invoke<number>('local_start').catch((e) => {
      starting = null;
      throw e;
    });
  }
  return starting;
}

/**
 * Start the generator in the background while the user is still choosing an image, so Python and the model
 * are already loaded when they press Generate. Only CPU and RAM are used until a generation starts; the
 * process stops again after 10 idle minutes.
 */
export function prewarmLocalGenerator() {
  if (busy) return;
  clearTimeout(idleTimer);
  startGenerator().then(
    () => {
      if (!busy) idleTimer = setTimeout(() => void stopLocalGenerator(), PREWARM_IDLE_MS);
    },
    () => {
      /* errors surface when the user generates */
    },
  );
}

interface ServerEvent {
  type: string;
  stage?: string;
  i?: number;
  n?: number;
  id?: string;
  white_id?: string;
  colored?: boolean;
  faces?: number;
  vertices?: number;
  seconds?: number;
  seed?: number;
  message?: string;
}

export class LocalEngine implements Engine {
  readonly id = 'local';
  readonly label = 'Hunyuan3D 2.1 on this PC';

  async generate(image: Blob, settings: GenerationSettings, onUpdate: (u: JobUpdate) => void, signal: AbortSignal): Promise<GenerationResult> {
    clearTimeout(idleTimer);
    busy = true;
    onUpdate({ phase: 'queued', message: 'Starting the local generator' });
    let port: number;
    try {
      port = await startGenerator();
    } catch (e) {
      busy = false;
      throw new SpaceError(String(e), 'server');
    }
    let base = `http://127.0.0.1:${port}`;
    const onAbort = () => {
      // Stopping the process frees the GPU immediately, even mid-step.
      void stopLocalGenerator();
    };
    signal.addEventListener('abort', onAbort, { once: true });

    const seed = settings.randomizeSeed ? Math.floor(Math.random() * 2 ** 31) : settings.seed;
    const q = new URLSearchParams({
      steps: String(settings.steps),
      guidance: String(settings.guidanceScale),
      octree: String(settings.octreeResolution),
      chunks: String(settings.numChunks),
      seed: String(seed),
      removeBg: settings.removeBackground ? '1' : '0',
      color: settings.textured ? '1' : '0',
    });
    const t0 = Date.now();
    let ok = false;
    try {
      const post = (b: string) =>
        fetch(`${b}/generate?${q}`, { method: 'POST', body: image, headers: { 'Content-Type': 'application/octet-stream' }, signal });
      let r: Response;
      try {
        r = await post(base);
      } catch (e) {
        if (signal.aborted) throw e;
        // the background-started generator may have exited; start a fresh one once
        starting = null;
        base = `http://127.0.0.1:${await startGenerator()}`;
        r = await post(base);
      }
      if (!r.ok || !r.body) throw new SpaceError(`The local generator answered HTTP ${r.status}.`, 'server');
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      let done: ServerEvent | null = null;
      for (;;) {
        const { value, done: end } = await reader.read();
        if (end) break;
        buf += dec.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          const ev = JSON.parse(line) as ServerEvent;
          if (ev.type === 'stage') {
            if (ev.stage === 'loading') onUpdate({ phase: 'queued', message: 'Loading the 7 GB model into memory. This happens each time the generator starts.' });
            else if (ev.stage === 'background') onUpdate({ phase: 'running', message: 'Removing the background' });
            else if (ev.stage === 'shape') onUpdate({ phase: 'running', message: 'Generating the shape' });
            else if (ev.stage === 'cleanup') onUpdate({ phase: 'downloading', message: 'Decoding the mesh, removing floaters, exporting GLB' });
            else if (ev.stage === 'color') onUpdate({ phase: 'downloading', message: 'Colouring the model from your image' });
          } else if (ev.type === 'step') {
            onUpdate({ phase: 'running', message: `Diffusion step ${ev.i} of ${ev.n}` });
          } else if (ev.type === 'done') {
            done = ev;
          } else if (ev.type === 'error') {
            throw new SpaceError(ev.message || 'The local generator failed.', 'server');
          } else if (ev.type === 'cancelled') {
            throw new SpaceError('Cancelled.', 'server');
          }
        }
      }
      if (!done?.id) throw new SpaceError('The local generator stopped before finishing. See generator.log in Settings, This PC, Open folder.', 'server');
      const g = await fetch(`${base}/result/${done.id}`, { signal });
      if (!g.ok) throw new SpaceError(`Could not read the result (HTTP ${g.status}).`, 'server');
      const glb = await g.blob();
      let whiteGlb: Blob | undefined;
      if (done.colored && done.white_id) {
        const w = await fetch(`${base}/result/${done.white_id}`, { signal });
        if (w.ok) whiteGlb = await w.blob();
      }
      ok = true;
      return {
        glb,
        whiteGlb,
        stats: { number_of_faces: done.faces, number_of_vertices: done.vertices, seconds: done.seconds, device: 'local GPU', ...(done.colored ? { coloring: 'image projection (vertex colours)' } : {}) },
        seed: done.seed ?? seed,
        serverSeconds: (Date.now() - t0) / 1000,
      };
    } catch (e) {
      if (signal.aborted) throw e;
      if (e instanceof TypeError) throw new SpaceError('Lost connection to the local generator (it may have run out of memory and closed). See generator.log in Settings, This PC, Open folder.', 'server');
      throw e;
    } finally {
      busy = false;
      signal.removeEventListener('abort', onAbort);
      if (ok && settingsStore.get().localKeepLoaded) {
        idleTimer = setTimeout(() => void stopLocalGenerator(), KEEP_LOADED_MS);
      } else {
        await stopLocalGenerator();
      }
    }
  }
}
