// Local asset library (IndexedDB). Works the same in the browser and in the Tauri desktop app.
// Model binaries stay on the user's device; a cloud library (Supabase) can sync later.

import type { GenerationSettings } from '../engine/types';

export interface Asset {
  id: string;
  name: string;
  folder: string; // '' = no folder
  createdAt: number;
  textured: boolean;
  settings: GenerationSettings;
  seed: number;
  stats: Record<string, unknown>;
  glb: Blob; // original output, never modified
  whiteGlb?: Blob; // untextured geometry original
  optimized?: { glb: Blob; label: string; triangles: number; createdAt: number };
  source: Blob; // the uploaded reference image
  thumb?: string; // data URL
  sizeBytes: number;
  engine: string;
}

export interface JobRecord {
  id: string;
  createdAt: number;
  finishedAt?: number;
  status: 'running' | 'done' | 'error' | 'cancelled';
  textured: boolean;
  settings: GenerationSettings;
  assetId?: string;
  error?: string;
  errorKind?: string;
  serverSeconds?: number;
  sourceThumb?: string;
}

export interface DownloadRecord {
  id: string;
  assetId: string;
  assetName: string;
  file: string;
  format: string;
  at: number;
}

const DB_NAME = 'forge3d';
const VERSION = 1;
let dbp: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('assets')) db.createObjectStore('assets', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('jobs')) db.createObjectStore('jobs', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('downloads')) db.createObjectStore('downloads', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

async function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

const changed = new EventTarget();
export const onDbChange = (cb: () => void) => {
  changed.addEventListener('change', cb);
  return () => changed.removeEventListener('change', cb);
};
const notify = () => changed.dispatchEvent(new Event('change'));

export const db = {
  async listAssets(): Promise<Asset[]> {
    const all = await tx<Asset[]>('assets', 'readonly', (s) => s.getAll());
    return all.sort((a, b) => b.createdAt - a.createdAt);
  },
  getAsset: (id: string) => tx<Asset | undefined>('assets', 'readonly', (s) => s.get(id)),
  async putAsset(a: Asset) {
    await tx('assets', 'readwrite', (s) => s.put(a));
    notify();
  },
  async deleteAsset(id: string) {
    await tx('assets', 'readwrite', (s) => s.delete(id));
    notify();
  },
  async listJobs(): Promise<JobRecord[]> {
    const all = await tx<JobRecord[]>('jobs', 'readonly', (s) => s.getAll());
    return all.sort((a, b) => b.createdAt - a.createdAt);
  },
  async putJob(j: JobRecord) {
    await tx('jobs', 'readwrite', (s) => s.put(j));
    notify();
  },
  async listDownloads(): Promise<DownloadRecord[]> {
    const all = await tx<DownloadRecord[]>('downloads', 'readonly', (s) => s.getAll());
    return all.sort((a, b) => b.at - a.at);
  },
  async addDownload(d: DownloadRecord) {
    await tx('downloads', 'readwrite', (s) => s.put(d));
    notify();
  },
  async usage(): Promise<{ usage?: number; quota?: number }> {
    try {
      return await navigator.storage.estimate();
    } catch {
      return {};
    }
  },
};
