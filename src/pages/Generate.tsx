import { useEffect, useMemo, useRef, useState } from 'react';
import { QUALITY_PRESETS, type GenerationSettings, type Quality } from '../engine/types';
import { Viewer } from '../components/Viewer';
import { AssetPanel } from '../components/AssetPanel';
import { settingsStore, useSettings } from '../lib/settings';
import { isDesktop } from '../lib/download';
import { refreshLocal, useLocal } from '../lib/local';
import { prewarmLocalGenerator } from '../engine/local';
import { cancelJob, clearJob, runJob, useJob } from '../lib/useJob';

const ACCEPT = ['image/png', 'image/jpeg', 'image/webp'];
const MAX_BYTES = 10 * 1024 * 1024;

function qualityOf(s: GenerationSettings): Quality | 'custom' {
  for (const [k, v] of Object.entries(QUALITY_PRESETS)) if (v.steps === s.steps && v.octreeResolution === s.octreeResolution) return k as Quality;
  return 'custom';
}

export function Generate() {
  const app = useSettings();
  const job = useJob();
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [s, setS] = useState<GenerationSettings>(app.defaults);
  const [advanced, setAdvanced] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const busy = !!job && ['uploading', 'queued', 'running', 'downloading'].includes(job.update.phase);
  const hasToken = !!app.hfToken.trim();
  const desktop = isDesktop();
  const local = desktop && app.engine === 'local';
  const { info: localInfo } = useLocal();
  useEffect(() => {
    if (desktop) void refreshLocal();
  }, [desktop]);
  const textured = s.textured;
  const localReady = local && !!localInfo?.installed;
  useEffect(() => {
    if (localReady) prewarmLocalGenerator();
  }, [localReady, file]);

  useEffect(() => {
    if (!file) return setPreview(null);
    const u = URL.createObjectURL(file);
    setPreview(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const f = [...(e.clipboardData?.files ?? [])].find((x) => ACCEPT.includes(x.type));
      if (f) take(f);
    };
    addEventListener('paste', onPaste);
    return () => removeEventListener('paste', onPaste);
  });

  function take(f: File | undefined) {
    if (!f) return;
    if (!ACCEPT.includes(f.type)) return setProblem('Use a PNG, JPG or WebP image.');
    if (f.size > MAX_BYTES) return setProblem('That image is over 10 MB. Use a smaller one.');
    setProblem(null);
    setFile(f);
    setName((n) => n || f.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').slice(0, 60));
  }

  async function start() {
    if (!file) return;
    if (local && !localInfo?.installed) {
      setProblem('Generating on this PC needs a one-time setup. Open Settings, This PC, and press Set up.');
      return;
    }
    if (textured && !local && !hasToken) {
      setProblem('Textured models need your free Hugging Face account connected in Settings. Anonymous GPU time (2 minutes a day) is too short for texturing.');
      return;
    }
    setProblem(null);
    const thumb = await smallThumb(file);
    runJob(file, s, name.trim() || 'Untitled model', thumb);
  }

  const q = qualityOf(s);
  const view = job?.asset?.glb ?? null;

  return (
    <div className="page generate">
      <section className="gen-left">
        <h1 className="page-title">Generate</h1>
        <div
          className={`drop ${drag ? 'drag' : ''} ${preview ? 'has' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            take(e.dataTransfer.files[0]);
          }}
          onClick={() => !preview && input.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => e.key === 'Enter' && !preview && input.current?.click()}
        >
          {preview ? (
            <>
              <img src={preview} alt="Reference" />
              <div className="drop-actions">
                <button className="btn ghost small" onClick={(e) => (e.stopPropagation(), input.current?.click())} disabled={busy}>Replace</button>
                <button className="btn ghost small" onClick={(e) => (e.stopPropagation(), setFile(null), setName(''))} disabled={busy}>Remove</button>
              </div>
            </>
          ) : (
            <div className="drop-hint">
              <strong>Drop a reference image</strong>
              <span>or click to browse, or paste. PNG, JPG, WebP up to 10 MB.</span>
              <span className="tip">Best results: one object, plain background, three-quarter view, whole object in frame.</span>
            </div>
          )}
          <input ref={input} type="file" accept={ACCEPT.join(',')} hidden onChange={(e) => (take(e.target.files?.[0]), (e.target.value = ''))} />
        </div>

        <label className="field">
          <span>Model name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Tactical rifle" maxLength={80} />
        </label>

        {desktop && (
          <div className="field">
            <span>Generate on</span>
            <div className="seg wide">
              <button className={!local ? 'on' : ''} disabled={busy} onClick={() => settingsStore.set({ engine: 'cloud' })}>Cloud GPU (free, daily limit)</button>
              <button className={local ? 'on' : ''} disabled={busy} onClick={() => settingsStore.set({ engine: 'local' })}>This PC (unlimited)</button>
            </div>
            <small>
              {local
                ? localInfo?.installed
                  ? `Runs on your ${localInfo.ready?.gpu ?? 'NVIDIA GPU'}. The generator starts when you press Generate and stops when it finishes.`
                  : 'Not set up yet. One-time setup in Settings, This PC (about 15 GB download).'
                : 'Runs on Hugging Face ZeroGPU under your account’s daily allowance.'}
            </small>
          </div>
        )}

        <div className="field">
          <span>Output</span>
          <div className="seg wide">
            <button className={textured ? 'on' : ''} onClick={() => setS({ ...s, textured: true })}>{local ? 'Coloured (fast)' : 'Textured (PBR)'}</button>
            <button className={!textured ? 'on' : ''} onClick={() => setS({ ...s, textured: false })}>Geometry only</button>
          </div>
          <small>
            {local
              ? textured
                ? 'Shape on your GPU, then colours projected from your image (about a second). The side shown in the image is sharp; hidden sides get softened colours. For full AI PBR textures use Cloud GPU.'
                : 'Untextured mesh from your GPU.'
              : textured
                ? 'Shape, then PBR textures: base color, metallic, roughness. About 2 minutes of GPU time.'
                : 'Untextured mesh. About 20 seconds of GPU time.'}
          </small>
        </div>

        <div className="field">
          <span>Shape quality</span>
          <div className="seg wide">
            {(['fast', 'standard', 'high'] as Quality[]).map((k) => (
              <button key={k} className={q === k ? 'on' : ''} onClick={() => setS({ ...s, ...QUALITY_PRESETS[k] })}>
                {k[0].toUpperCase() + k.slice(1)}
              </button>
            ))}
          </div>
          <small>{q === 'custom' ? 'Custom values set in Advanced.' : `${s.steps} steps, mesh resolution ${s.octreeResolution}. Higher takes longer${local ? '' : ' and uses more GPU time'}.`}</small>
        </div>

        <button className="disclosure" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>
          Advanced settings
        </button>
        {advanced && (
          <div className="advanced">
            <label className="check">
              <input type="checkbox" checked={s.removeBackground} onChange={(e) => setS({ ...s, removeBackground: e.target.checked })} />
              <span>Remove background before generating</span>
            </label>
            <Slider label="Inference steps" min={5} max={100} step={1} value={s.steps} onChange={(v) => setS({ ...s, steps: v })} hint="More steps refine the shape; time grows roughly in proportion." />
            <Slider label="Mesh resolution (octree)" min={64} max={512} step={16} value={s.octreeResolution} onChange={(v) => setS({ ...s, octreeResolution: v })} hint="Higher keeps finer detail and produces more triangles." />
            <Slider label="Guidance scale" min={1} max={15} step={0.5} value={s.guidanceScale} onChange={(v) => setS({ ...s, guidanceScale: v })} hint="How strictly the shape follows the image." />
            <div className="row">
              <label className="field grow">
                <span>Seed</span>
                <input type="number" min={0} max={2 ** 31} value={s.seed} disabled={s.randomizeSeed} onChange={(e) => setS({ ...s, seed: Math.max(0, Math.floor(+e.target.value || 0)) })} />
              </label>
              <label className="check">
                <input type="checkbox" checked={s.randomizeSeed} onChange={(e) => setS({ ...s, randomizeSeed: e.target.checked })} />
                <span>Random</span>
              </label>
            </div>
            {!local && <p className="note">Texture settings (number of views, map resolution) are fixed by the GPU Space and cannot be changed from here.</p>}
          </div>
        )}

        {!hasToken && !local && (
          <div className="callout">
            <strong>Connect Hugging Face for textured models.</strong> Generation runs on Hugging Face's free GPUs under your own free account: 5 GPU-minutes a day, about 2 textured models.{' '}
            <a href="#settings">Connect in Settings</a>
          </div>
        )}
        {local && localInfo && !localInfo.installed && (
          <div className="callout">
            <strong>Set up this PC once.</strong> Forge3D downloads a private Python, PyTorch and the Hunyuan3D 2.1 shape model (about 15 GB in total) into its own folder. <a href="#settings">Open Settings</a>
          </div>
        )}
        {problem && <div className="callout warn">{problem}</div>}

        <div className="gen-actions">
          {busy ? (
            <button className="btn danger big" onClick={cancelJob}>Cancel</button>
          ) : (
            <button className="btn primary big" onClick={start} disabled={!file}>
              Generate 3D
            </button>
          )}
        </div>
      </section>

      <section className="gen-right">
        <Viewer glb={view} />
        {job && <JobStatus />}
        {job?.asset && <AssetPanel asset={job.asset} compact />}
      </section>
    </div>
  );
}

function JobStatus() {
  const job = useJob()!;
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const u = job.update;
  const elapsed = Math.round((Date.now() - job.startedAt) / 1000);
  const onGpu = job.runningSince ? Math.round((Date.now() - job.runningSince) / 1000) : 0;
  const steps = useMemo(
    () =>
      job.engine === 'local'
        ? [
            { id: 'queued', label: 'Load model' },
            { id: 'running', label: 'Shape' },
            { id: 'downloading', label: 'Mesh cleanup' },
            { id: 'done', label: 'Saved' },
          ]
        : [
            { id: 'uploading', label: 'Upload' },
            { id: 'queued', label: 'Waiting for GPU' },
            { id: 'running', label: job.textured ? 'Shape + texture' : 'Shape' },
            { id: 'downloading', label: 'Download' },
            { id: 'done', label: 'Saved' },
          ],
    [job.textured, job.engine],
  );
  const order = steps.map((x) => x.id);
  const cur = order.indexOf(u.phase);
  const failed = u.phase === 'error' || u.phase === 'cancelled';
  let detail = '';
  if (job.engine === 'local') {
    if (u.phase === 'queued') detail = `Preparing · ${elapsed} s`;
    if (u.phase === 'running') detail = `On your GPU for ${onGpu} s`;
    if (u.phase === 'downloading') detail = 'Finishing the mesh';
  } else if (u.phase === 'queued') detail = u.position !== undefined ? `Position ${u.position + 1} of ${u.queueSize ?? '?'} in the GPU queue${u.eta ? ` · server estimate ${Math.round(u.eta)} s` : ''}` : 'Joining the GPU queue';
  else if (u.phase === 'running') detail = `On the GPU for ${onGpu} s${u.eta ? ` · server estimate ${Math.round(u.eta)} s` : ''}`;
  else if (u.phase === 'downloading') detail = 'Fetching the model files';
  if (u.phase === 'uploading') detail = 'Sending the image';
  if (u.phase === 'done') detail = `Finished in ${elapsed} s and saved to My Assets`;

  return (
    <div className={`status ${failed ? 'failed' : ''}`} aria-live="polite">
      <ol className="steps">
        {steps.map((st, i) => (
          <li key={st.id} className={failed ? (i <= Math.max(cur, 0) ? 'bad' : '') : i < cur || u.phase === 'done' ? 'done' : i === cur ? 'now' : ''}>
            {st.label}
          </li>
        ))}
      </ol>
      {!failed && <div className="status-detail">{u.phase !== 'done' && <span className="spinner" />} {detail}</div>}
      {u.message && !failed && <div className="status-log">{u.message}</div>}
      {failed && job.error && (
        <div className="status-error">
          <p>{explain(job.error.kind, job.error.message, job.engine)}</p>
          <div className="row">
            {job.input && job.error.kind !== 'cancelled' && (
              <button className="btn primary small" onClick={() => runJob(job.input!.image, job.input!.settings, job.input!.name, job.input!.sourceThumb)}>Retry</button>
            )}
            <button className="btn ghost small" onClick={clearJob}>Dismiss</button>
          </div>
        </div>
      )}
    </div>
  );
}

function explain(kind: string, msg: string, engine?: 'cloud' | 'local') {
  if (engine === 'local' && kind === 'cancelled') return 'Cancelled. The local generator was stopped and your GPU is free again.';
  if (kind === 'quota') return `Out of free GPU time for now. Hugging Face resets the daily allowance 24 hours after your first use. Details: ${msg}`;
  if (kind === 'auth') return 'Hugging Face rejected the token. Check it in Settings.';
  if (kind === 'cancelled') return 'Cancelled. A job that had already reached the GPU may still have used some quota.';
  return msg;
}

function Slider(p: { label: string; min: number; max: number; step: number; value: number; onChange: (v: number) => void; hint?: string }) {
  return (
    <label className="field slider">
      <span>
        {p.label} <b>{p.value}</b>
      </span>
      <input type="range" min={p.min} max={p.max} step={p.step} value={p.value} onChange={(e) => p.onChange(+e.target.value)} />
      {p.hint && <small>{p.hint}</small>}
    </label>
  );
}

async function smallThumb(f: Blob): Promise<string | undefined> {
  try {
    const bmp = await createImageBitmap(f);
    const s = 160 / Math.max(bmp.width, bmp.height);
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * s);
    c.height = Math.round(bmp.height * s);
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
    return c.toDataURL('image/webp', 0.8);
  } catch {
    return undefined;
  }
}
