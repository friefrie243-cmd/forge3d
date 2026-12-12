// Generation on this PC's NVIDIA GPU (Windows app only). The Rust side starts the bundled Python generator
// on demand; this client streams its real progress (model loading, each diffusion step, mesh cleanup) and
// stops the process afterwards so the GPU is released.

import { invoke } from '@tauri-apps/api/core';
import type { Engine, GenerationResult, GenerationSettings, JobUpdate } from './types';
import { SpaceError } from './hunyuanSpace';
import { settingsStore } from '../lib/settings';

let idleTimer: ReturnType<typeof setTimeout> | undefined;
const KEEP_LOADED_MS = 5 * 60 * 1000;

export async function stopLocalGenerator() {
  clearTimeout(idleTimer);
  idleTimer = undefined;
  try {
    await invoke('local_stop');
  } catch {
    /* not running */
  }
}

interface ServerEvent {
  type: string;
  stage?: string;
  i?: number;
  n?: number;
  id?: string;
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
    onUpdate({ phase: 'queued', message: 'Starting the local generator' });
    let port: number;
    try {
      port = await invoke<number>('local_start');
    } catch (e) {
      throw new SpaceError(String(e), 'server');
    }
    const base = `http://127.0.0.1:${port}`;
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
    });
    const t0 = Date.now();
    let ok = false;
    try {
      const r = await fetch(`${base}/generate?${q}`, {
        method: 'POST',
        body: image,
        headers: { 'Content-Type': 'application/octet-stream' },
        signal,
      });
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
      ok = true;
      return {
        glb,
        stats: { number_of_faces: done.faces, number_of_vertices: done.vertices, seconds: done.seconds, device: 'local GPU' },
        seed: done.seed ?? seed,
        serverSeconds: (Date.now() - t0) / 1000,
      };
    } catch (e) {
      if (signal.aborted) throw e;
      if (e instanceof TypeError) throw new SpaceError('Lost connection to the local generator (it may have run out of memory and closed). See generator.log in Settings, This PC, Open folder.', 'server');
      throw e;
    } finally {
      signal.removeEventListener('abort', onAbort);
      if (ok && settingsStore.get().localKeepLoaded) {
        idleTimer = setTimeout(() => void stopLocalGenerator(), KEEP_LOADED_MS);
      } else {
        await stopLocalGenerator();
      }
    }
  }
}
