// Engine abstraction: the app never talks to a GPU provider directly, only through this interface,
// so another engine (our own ZeroGPU Space, or a paid provider the owner approves) can be added later.

export type Quality = 'fast' | 'standard' | 'high';

export interface GenerationSettings {
  textured: boolean;
  removeBackground: boolean;
  steps: number; // Shape inference steps (1-100)
  guidanceScale: number; // Shape guidance (0.1-20)
  octreeResolution: number; // Shape mesh resolution (64-512)
  numChunks: number; // decoder chunking, memory/speed only
  seed: number;
  randomizeSeed: boolean;
}

export type JobPhase =
  | 'uploading'
  | 'queued' // waiting for a GPU slot; position/eta come from the server
  | 'running' // the server has started the job
  | 'downloading'
  | 'done'
  | 'error'
  | 'cancelled';

export interface JobUpdate {
  phase: JobPhase;
  /** queue position, 0 = next; only when the server reports it */
  position?: number;
  queueSize?: number;
  /** server's own ETA in seconds (an estimate the server computed, not ours) */
  eta?: number;
  message?: string;
}

export interface GenerationResult {
  glb: Blob; // textured GLB when textured=true, otherwise the white mesh
  whiteGlb?: Blob; // untextured mesh, kept as the geometry original
  stats: Record<string, unknown>;
  seed: number;
  serverSeconds?: number;
}

export interface Engine {
  id: string;
  label: string;
  generate(
    image: Blob,
    settings: GenerationSettings,
    onUpdate: (u: JobUpdate) => void,
    signal: AbortSignal,
  ): Promise<GenerationResult>;
}

export const QUALITY_PRESETS: Record<Quality, Pick<GenerationSettings, 'steps' | 'octreeResolution'>> = {
  fast: { steps: 15, octreeResolution: 192 },
  standard: { steps: 30, octreeResolution: 256 },
  high: { steps: 50, octreeResolution: 384 },
};

export const DEFAULT_SETTINGS: GenerationSettings = {
  textured: true,
  removeBackground: true,
  steps: 30,
  guidanceScale: 5,
  octreeResolution: 256,
  numChunks: 8000,
  seed: 1234,
  randomizeSeed: true,
};
