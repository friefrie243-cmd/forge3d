// Client for a Hugging Face Space running the official Hunyuan3D 2.1 Gradio app (Gradio 4.x queue protocol).
// Verified 2026-12-12 against https://huggingface.co/spaces/tencent/Hunyuan3D-2.1 from a third-party origin:
// /upload -> /queue/join -> /queue/data (SSE) -> GLB download, all CORS-enabled.
//
// GPU time is charged by Hugging Face ZeroGPU to the caller. Without a token the anonymous quota applies
// (2 GPU-min/day, too little for textured jobs); with the user's own Hugging Face token their account quota applies.

import type { Engine, GenerationResult, GenerationSettings, JobUpdate } from './types';

interface FileData {
  path: string;
  url?: string;
  orig_name?: string;
  size?: number;
  meta: { _type: 'gradio.FileData' };
}

interface GradioConfig {
  components: { id: number; type: string }[];
  dependencies: { api_name?: string | null; inputs: number[]; targets?: [number | null, string][] }[];
}

export class SpaceError extends Error {
  constructor(message: string, readonly kind: 'quota' | 'auth' | 'server' | 'network' | 'input' = 'server') {
    super(message);
  }
}

function classify(raw: string): SpaceError {
  const text = raw || 'The GPU server returned an error without a message.';
  const t = text.toLowerCase();
  if (t.includes('quota') || t.includes('gpu duration') || t.includes('maximum allowed') || t.includes('exceeded'))
    return new SpaceError(text, 'quota');
  if (t.includes('401') || t.includes('unauthorized') || t.includes('invalid token')) return new SpaceError(text, 'auth');
  return new SpaceError(text, 'server');
}

export class HunyuanSpaceEngine implements Engine {
  readonly id: string;
  readonly label: string;
  private config?: GradioConfig;

  constructor(readonly root: string, label: string, private getToken: () => string | null) {
    this.root = root.replace(/\/+$/, '');
    this.id = this.root;
    this.label = label;
  }

  private headers(extra: Record<string, string> = {}): HeadersInit {
    const token = this.getToken();
    return token ? { ...extra, Authorization: `Bearer ${token}` } : extra;
  }

  private async loadConfig(signal: AbortSignal): Promise<GradioConfig> {
    if (this.config) return this.config;
    const r = await fetch(`${this.root}/config`, { headers: this.headers(), signal });
    if (!r.ok) throw new SpaceError(`The GPU Space is not reachable (HTTP ${r.status}). It may be starting up or paused.`, 'network');
    this.config = (await r.json()) as GradioConfig;
    return this.config;
  }

  private async upload(image: Blob, signal: AbortSignal): Promise<FileData> {
    const fd = new FormData();
    const ext = image.type === 'image/jpeg' ? 'jpg' : image.type === 'image/webp' ? 'webp' : 'png';
    fd.append('files', image, `input.${ext}`);
    const r = await fetch(`${this.root}/upload`, { method: 'POST', body: fd, headers: this.headers(), signal });
    if (!r.ok) throw new SpaceError(`Image upload to the GPU Space failed (HTTP ${r.status}).`, 'network');
    const paths = (await r.json()) as string[];
    return { path: paths[0], orig_name: `input.${ext}`, meta: { _type: 'gradio.FileData' } };
  }

  async generate(
    image: Blob,
    s: GenerationSettings,
    onUpdate: (u: JobUpdate) => void,
    signal: AbortSignal,
  ): Promise<GenerationResult> {
    onUpdate({ phase: 'uploading' });
    const cfg = await this.loadConfig(signal);
    const apiName = s.textured ? 'generation_all' : 'shape_generation';
    const fnIndex = cfg.dependencies.findIndex((d) => d.api_name === apiName);
    if (fnIndex < 0) throw new SpaceError(`This Space has no "${apiName}" endpoint. Its API may have changed.`, 'server');
    const dep = cfg.dependencies[fnIndex];

    const file = await this.upload(image, signal);

    // Named inputs in the order the official app declares them (state components are filled with null).
    const named: unknown[] = [
      file, null, null, null, null, // image, multiview front/back/left/right (unused by the single-image model)
      s.steps, s.guidanceScale, s.seed, s.octreeResolution, s.removeBackground, s.numChunks, s.randomizeSeed,
    ];
    const types = new Map(cfg.components.map((c) => [c.id, c.type]));
    const data: unknown[] = [];
    let k = 0;
    for (const id of dep.inputs) data.push(types.get(id) === 'state' ? null : named[k++]);
    if (k !== named.length) throw new SpaceError('The Space API shape does not match this app version.', 'server');

    const session = crypto.randomUUID().replace(/-/g, '').slice(0, 11);
    const trigger = dep.targets?.[0]?.[0] ?? null;
    const join = await fetch(`${this.root}/queue/join`, {
      method: 'POST',
      headers: this.headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ data, fn_index: fnIndex, trigger_id: trigger, session_hash: session, event_data: null }),
      signal,
    });
    if (!join.ok) throw classify(`Could not join the GPU queue (HTTP ${join.status}). ${await join.text()}`);
    const { event_id: eventId } = (await join.json()) as { event_id: string };
    onUpdate({ phase: 'queued' });

    const onAbort = () => {
      // Best effort: ask Gradio to drop the event. A job already on the GPU may still finish server-side.
      fetch(`${this.root}/reset`, {
        method: 'POST',
        headers: this.headers({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ event_id: eventId }),
        keepalive: true,
      }).catch(() => undefined);
    };
    signal.addEventListener('abort', onAbort, { once: true });

    const output = await this.stream(session, eventId, onUpdate, signal);
    signal.removeEventListener('abort', onAbort);

    const pick = (x: unknown): FileData | undefined => {
      const v = (x as { value?: FileData } | null)?.value ?? (x as FileData | null);
      return v && typeof v === 'object' && 'path' in v ? v : undefined;
    };
    const out = output.data;
    const whiteRef = pick(out[0]);
    const texRef = s.textured ? pick(out[1]) : undefined;
    const stats = (s.textured ? out[3] : out[2]) as Record<string, unknown>;
    const seed = Number(s.textured ? out[4] : out[3]);
    if (!whiteRef) throw new SpaceError('The Space finished but returned no mesh.', 'server');
    if (s.textured && !texRef) throw new SpaceError('Shape finished, but texture generation returned no file.', 'server');

    onUpdate({ phase: 'downloading' });
    const fetchFile = async (f: FileData) => {
      const url = f.url ?? `${this.root}/file=${f.path}`;
      const r = await fetch(url, { headers: this.headers(), signal });
      if (!r.ok) throw new SpaceError(`Downloading the model failed (HTTP ${r.status}).`, 'network');
      return new Blob([await r.arrayBuffer()], { type: 'model/gltf-binary' });
    };
    const whiteGlb = await fetchFile(whiteRef);
    const glb = texRef ? await fetchFile(texRef) : whiteGlb;
    return { glb, whiteGlb: texRef ? whiteGlb : undefined, stats: stats ?? {}, seed, serverSeconds: output.duration };
  }

  private async stream(
    session: string,
    eventId: string,
    onUpdate: (u: JobUpdate) => void,
    signal: AbortSignal,
  ): Promise<{ data: unknown[]; duration?: number }> {
    const r = await fetch(`${this.root}/queue/data?session_hash=${session}`, { headers: this.headers(), signal });
    if (!r.ok || !r.body) throw new SpaceError(`Lost the GPU queue stream (HTTP ${r.status}).`, 'network');
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let idx: number;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const line = chunk.split('\n').find((l) => l.startsWith('data:'));
        if (!line) continue;
        let msg: Record<string, any>;
        try {
          msg = JSON.parse(line.slice(5).trim());
        } catch {
          continue;
        }
        if (msg.event_id && msg.event_id !== eventId) continue;
        switch (msg.msg) {
          case 'estimation':
            onUpdate({ phase: 'queued', position: msg.rank, queueSize: msg.queue_size, eta: msg.rank_eta ?? undefined });
            break;
          case 'process_starts':
            onUpdate({ phase: 'running', eta: msg.eta ?? undefined });
            break;
          case 'log':
            if (msg.log) onUpdate({ phase: 'running', message: String(msg.log) });
            break;
          case 'unexpected_error':
            throw classify(String(msg.message ?? ''));
          case 'process_completed': {
            if (!msg.success || msg.output?.error !== undefined) throw classify(String(msg.output?.error ?? msg.output?.title ?? ''));
            return { data: msg.output.data as unknown[], duration: msg.output.duration };
          }
        }
      }
    }
    throw new SpaceError('The GPU queue closed before the job finished.', 'network');
  }
}
