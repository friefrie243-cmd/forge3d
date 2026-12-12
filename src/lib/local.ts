// State of local (this PC) generation: install status and live setup progress, shared across pages.

import { useSyncExternalStore } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { isDesktop } from './download';

export interface LocalInfo {
  supported: boolean;
  root: string;
  installed: boolean;
  ready: { gpu?: string; vram?: number; model?: string } | null;
  running: boolean;
  port: number | null;
  free_bytes: number | null;
  setup_running: boolean;
}

export interface SetupProgress {
  running: boolean;
  step?: number;
  total?: number;
  label?: string;
  bar?: { label: string; done: number; total: number };
  log: string[];
  error?: string;
  finished?: boolean;
}

interface Store {
  info: LocalInfo | null;
  setup: SetupProgress;
}

let store: Store = { info: null, setup: { running: false, log: [] } };
const subs = new Set<() => void>();
const set = (p: Partial<Store>) => {
  store = { ...store, ...p };
  subs.forEach((f) => f());
};
const setSetup = (p: Partial<SetupProgress>) => set({ setup: { ...store.setup, ...p } });

let listening = false;
async function ensureListening() {
  if (listening || !isDesktop()) return;
  listening = true;
  await listen<{ kind: string; step?: number; total?: number; text: string }>('local-setup', (e) => {
    const ev = e.payload;
    if (ev.kind === 'step') setSetup({ step: ev.step, total: ev.total, label: ev.text, bar: undefined });
    else if (ev.kind === 'log') setSetup({ log: [...store.setup.log.slice(-40), ev.text] });
    else if (ev.kind === 'json') {
      try {
        const j = JSON.parse(ev.text);
        if (j.type === 'progress') {
          const what = j.stage === 'verify' ? `Checking ${j.file}` : `Downloading ${j.file}`;
          setSetup({ bar: { label: what, done: j.done, total: j.total } });
        } else if (j.type === 'stage') {
          const names: Record<string, string> = { gpu: 'Checking the GPU', verify: `Verifying ${j.file ?? 'download'}`, rembg: 'Downloading the background-removal model' };
          setSetup({ log: [...store.setup.log.slice(-40), names[j.stage] ?? j.stage] });
        } else if (j.type === 'gpu') {
          setSetup({ log: [...store.setup.log.slice(-40), `GPU: ${j.name}, ${(j.vram / 2 ** 30).toFixed(1)} GB`] });
        } else if (j.type === 'error') {
          setSetup({ log: [...store.setup.log.slice(-40), j.message] });
        }
      } catch {
        /* not JSON */
      }
    } else if (ev.kind === 'done') {
      setSetup({ running: false, finished: true, bar: undefined });
      void refreshLocal();
    } else if (ev.kind === 'error') {
      setSetup({ running: false, error: ev.text, bar: undefined });
      void refreshLocal();
    }
  });
}

export async function refreshLocal() {
  if (!isDesktop()) return null;
  await ensureListening();
  try {
    const info = await invoke<LocalInfo>('local_info');
    set({ info });
    if (info.setup_running && !store.setup.running) setSetup({ running: true });
    return info;
  } catch {
    return null;
  }
}

export async function startSetup() {
  await ensureListening();
  set({ setup: { running: true, log: [], step: 0, total: 7, label: 'Starting' } });
  try {
    await invoke('local_setup');
  } catch (e) {
    if (!store.setup.error) setSetup({ running: false, error: String(e) });
  }
}

export const cancelSetup = () => invoke('local_setup_cancel');
export const openLocalFolder = () => invoke('local_open_folder');

export const useLocal = () =>
  useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => store,
  );
