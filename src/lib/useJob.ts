// Runs one generation job: engine call, real status, persistence to the local library and history.
// Job state lives in a module-level store so it survives navigating between pages.

import { useSyncExternalStore } from 'react';
import { HunyuanSpaceEngine, SpaceError } from '../engine/hunyuanSpace';
import { LocalEngine } from '../engine/local';
import { isDesktop } from './download';
import type { GenerationSettings, JobUpdate } from '../engine/types';
import { db, type Asset } from './db';
import { thumbnail } from './model';
import { settingsStore } from './settings';

export interface JobState {
  id: string;
  name: string;
  textured: boolean;
  engine: 'cloud' | 'local';
  update: JobUpdate;
  startedAt: number;
  runningSince?: number;
  error?: { message: string; kind: string };
  asset?: Asset;
  input?: { image: Blob; settings: GenerationSettings; name: string; sourceThumb?: string };
}

export const activeEngineKind = (): 'cloud' | 'local' => (isDesktop() && settingsStore.get().engine === 'local' ? 'local' : 'cloud');

export function makeEngine() {
  const s = settingsStore.get();
  if (activeEngineKind() === 'local') return new LocalEngine();
  return new HunyuanSpaceEngine(s.spaceUrl, 'Hunyuan3D 2.1 on Hugging Face ZeroGPU', () => settingsStore.get().hfToken.trim() || null);
}

let job: JobState | null = null;
let abort: AbortController | null = null;
const subs = new Set<() => void>();
const set = (j: JobState | null) => {
  job = j;
  subs.forEach((f) => f());
};
const patch = (id: string, p: Partial<JobState>) => {
  if (job && job.id === id) set({ ...job, ...p });
};

export async function runJob(image: Blob, settings: GenerationSettings, name: string, sourceThumb?: string) {
  abort?.abort();
  if (activeEngineKind() === 'local') settings = { ...settings, textured: false }; // local mode makes shapes only
  const ctl = new AbortController();
  abort = ctl;
  const id = crypto.randomUUID();
  const startedAt = Date.now();
  set({ id, name, textured: settings.textured, engine: activeEngineKind(), update: { phase: activeEngineKind() === 'local' ? 'queued' : 'uploading' }, startedAt, input: { image, settings, name, sourceThumb } });
  await db.putJob({ id, createdAt: startedAt, status: 'running', textured: settings.textured, settings, sourceThumb });
  const engine = makeEngine();
  try {
    const res = await engine.generate(
      image,
      settings,
      (u) => {
        if (!job || job.id !== id) return;
        const runningSince = job.runningSince ?? (u.phase === 'running' ? Date.now() : undefined);
        patch(id, { update: { ...(u.phase === job.update.phase ? job.update : {}), ...u }, runningSince });
      },
      ctl.signal,
    );
    let thumb: string | undefined;
    try {
      thumb = await thumbnail(res.glb);
    } catch {
      thumb = sourceThumb;
    }
    const asset: Asset = {
      id: crypto.randomUUID(),
      name,
      folder: '',
      createdAt: Date.now(),
      textured: settings.textured,
      settings,
      seed: res.seed,
      stats: res.stats,
      glb: res.glb,
      whiteGlb: res.whiteGlb,
      source: image,
      thumb,
      sizeBytes: res.glb.size,
      engine: engine.label,
    };
    await db.putAsset(asset);
    await db.putJob({ id, createdAt: startedAt, finishedAt: Date.now(), status: 'done', textured: settings.textured, settings, assetId: asset.id, serverSeconds: res.serverSeconds, sourceThumb });
    patch(id, { update: { phase: 'done' }, asset });
    return asset;
  } catch (e) {
    const cancelled = ctl.signal.aborted;
    const kind = e instanceof SpaceError ? e.kind : cancelled ? 'cancelled' : 'network';
    const message = cancelled ? 'Cancelled.' : e instanceof Error ? e.message : String(e);
    await db.putJob({ id, createdAt: startedAt, finishedAt: Date.now(), status: cancelled ? 'cancelled' : 'error', textured: settings.textured, settings, error: message, errorKind: kind, sourceThumb });
    patch(id, { update: { phase: cancelled ? 'cancelled' : 'error' }, error: { message, kind } });
    return null;
  }
}

export const cancelJob = () => abort?.abort();
export const clearJob = () => set(null);
export const useJob = () =>
  useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => job,
  );
