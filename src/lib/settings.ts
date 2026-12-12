import { useSyncExternalStore } from 'react';
import { DEFAULT_SETTINGS, type GenerationSettings } from '../engine/types';

export const OFFICIAL_SPACE = 'https://tencent-hunyuan3d-2-1.hf.space';

export interface AppSettings {
  hfToken: string; // the user's own Hugging Face token; stored only on this device
  spaceUrl: string; // which Hunyuan3D 2.1 Space to use
  defaults: GenerationSettings;
  exportName: 'name' | 'name-date';
  engine: 'cloud' | 'local'; // where to generate; 'local' only in the Windows app
  localKeepLoaded: boolean; // keep the local model in memory for 5 minutes after a generation
}

const KEY = 'forge3d.settings.v1';
const initial: AppSettings = { hfToken: '', spaceUrl: OFFICIAL_SPACE, defaults: DEFAULT_SETTINGS, exportName: 'name', engine: 'cloud', localKeepLoaded: false };

function load(): AppSettings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return initial;
    const v = JSON.parse(raw) as Partial<AppSettings>;
    return { ...initial, ...v, defaults: { ...DEFAULT_SETTINGS, ...(v.defaults ?? {}) } };
  } catch {
    return initial;
  }
}

let state = load();
const subs = new Set<() => void>();

export const settingsStore = {
  get: () => state,
  set(patch: Partial<AppSettings>) {
    state = { ...state, ...patch };
    try {
      localStorage.setItem(KEY, JSON.stringify(state));
    } catch {
      /* storage unavailable: keep in memory */
    }
    subs.forEach((f) => f());
  },
  subscribe(f: () => void) {
    subs.add(f);
    return () => subs.delete(f);
  },
};

export const useSettings = () => useSyncExternalStore(settingsStore.subscribe, settingsStore.get);
