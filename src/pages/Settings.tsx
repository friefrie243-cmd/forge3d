import { useEffect, useState } from 'react';
import { OFFICIAL_SPACE, settingsStore, useSettings } from '../lib/settings';
import { DEFAULT_SETTINGS } from '../engine/types';
import { db } from '../lib/db';
import { fmtBytes } from '../lib/model';
import { isDesktop } from '../lib/download';
import { cancelSetup, openLocalFolder, refreshLocal, startSetup, useLocal } from '../lib/local';

export function SettingsPage() {
  const s = useSettings();
  const [token, setToken] = useState(s.hfToken);
  const [show, setShow] = useState(false);
  const [check, setCheck] = useState<{ ok: boolean; text: string } | null>(null);
  const [space, setSpace] = useState(s.spaceUrl);
  const [usage, setUsage] = useState<{ usage?: number; quota?: number }>({});
  useEffect(() => {
    db.usage().then(setUsage);
  }, []);

  async function saveToken() {
    const t = token.trim();
    if (t && !/^hf_[A-Za-z0-9]{20,}$/.test(t)) return setCheck({ ok: false, text: 'That does not look like a Hugging Face token (they start with hf_).' });
    settingsStore.set({ hfToken: t });
    if (!t) return setCheck({ ok: true, text: 'Disconnected.' });
    setCheck({ ok: true, text: 'Checking…' });
    try {
      const r = await fetch('https://huggingface.co/api/whoami-v2', { headers: { Authorization: `Bearer ${t}` } });
      if (r.status === 401) return setCheck({ ok: false, text: 'Hugging Face says this token is invalid or revoked.' });
      const j = await r.json();
      setCheck({ ok: true, text: `Connected as ${j.name ?? 'your account'}. Generations now use your own free GPU allowance.` });
    } catch {
      setCheck({ ok: true, text: 'Saved. (Could not reach Hugging Face to confirm the account from here; a generation will confirm it.)' });
    }
  }

  return (
    <div className="page narrow">
      <h1 className="page-title">Settings</h1>

      {isDesktop() && <ThisPC />}

      <section className="card-section">
        <h2>Hugging Face connection</h2>
        <p>
          Models are generated on Hugging Face's free ZeroGPU hardware. Each free account gets 5 GPU-minutes a day; a textured model uses
          about 2 minutes, so roughly 2 textured models a day. The token is stored only on this device and sent only to Hugging Face.
        </p>
        <ol className="howto">
          <li>Create or sign in to a free account at <a href="https://huggingface.co/join" target="_blank" rel="noreferrer">huggingface.co</a>.</li>
          <li>Open <a href="https://huggingface.co/settings/tokens/new?tokenType=read" target="_blank" rel="noreferrer">Settings, Access Tokens, New token</a>, choose type “Read”, create it.</li>
          <li>Paste it below. You can revoke it on Hugging Face at any time.</li>
        </ol>
        <div className="row">
          <input className="grow" type={show ? 'text' : 'password'} value={token} placeholder="hf_…" autoComplete="off" spellCheck={false} onChange={(e) => setToken(e.target.value)} />
          <button className="btn ghost small" onClick={() => setShow(!show)}>{show ? 'Hide' : 'Show'}</button>
          <button className="btn primary small" onClick={saveToken}>{s.hfToken ? 'Update' : 'Connect'}</button>
          {s.hfToken && <button className="btn ghost small" onClick={() => (setToken(''), settingsStore.set({ hfToken: '' }), setCheck({ ok: true, text: 'Disconnected.' }))}>Disconnect</button>}
        </div>
        {check && <p className={check.ok ? 'ok' : 'err'}>{check.text}</p>}
      </section>

      <section className="card-section">
        <h2>Generation server</h2>
        <p>Any Hugging Face Space running the official Hunyuan3D 2.1 app works. The default is Tencent's public Space.</p>
        <div className="row">
          <input className="grow" value={space} onChange={(e) => setSpace(e.target.value)} spellCheck={false} />
          <button className="btn primary small" onClick={() => settingsStore.set({ spaceUrl: space.trim().replace(/\/+$/, '') || OFFICIAL_SPACE })}>Save</button>
          <button className="btn ghost small" onClick={() => (setSpace(OFFICIAL_SPACE), settingsStore.set({ spaceUrl: OFFICIAL_SPACE }))}>Use default</button>
        </div>
      </section>

      <section className="card-section">
        <h2>Default generation settings</h2>
        <label className="check">
          <input type="checkbox" checked={s.defaults.textured} onChange={(e) => settingsStore.set({ defaults: { ...s.defaults, textured: e.target.checked } })} />
          <span>Textured by default</span>
        </label>
        <label className="check">
          <input type="checkbox" checked={s.defaults.removeBackground} onChange={(e) => settingsStore.set({ defaults: { ...s.defaults, removeBackground: e.target.checked } })} />
          <span>Remove background by default</span>
        </label>
        <button className="btn ghost small" onClick={() => settingsStore.set({ defaults: DEFAULT_SETTINGS })}>Reset defaults</button>
      </section>

      <section className="card-section">
        <h2>Storage on this device</h2>
        <p>{usage.usage !== undefined ? `${fmtBytes(usage.usage)} used${usage.quota ? ` of about ${fmtBytes(usage.quota)} available to this app` : ''}.` : 'Usage unavailable.'}</p>
      </section>
    </div>
  );
}

function ThisPC() {
  const s = useSettings();
  const { info, setup } = useLocal();
  useEffect(() => {
    void refreshLocal();
  }, []);
  const pct = setup.bar && setup.bar.total ? Math.min(100, (setup.bar.done / setup.bar.total) * 100) : null;
  const lowDisk = info?.free_bytes != null && !info.installed && info.free_bytes < 22e9;
  return (
    <section className="card-section" id="this-pc">
      <h2>This PC (unlimited local generation)</h2>
      <p>
        Generates 3D shapes with Tencent Hunyuan3D 2.1 on your own NVIDIA GPU: no account, no daily limit. The generator starts only when you press
        Generate and closes when the model is done, so your GPU is free the rest of the time. Local models can be coloured from your image in
        about a second; full AI PBR texturing needs about 21 GB of GPU memory, so that still uses the Cloud GPU.
      </p>
      <p className="note">
        Needs an NVIDIA GPU with 8 GB or more and an up-to-date driver. One-time setup downloads about 15 GB (private Python, PyTorch with CUDA,
        the 7.4 GB shape model) into {info?.root ?? 'the app’s local data folder'}. Nothing else on your PC is changed.
      </p>
      {info?.installed && !setup.running && (
        <p className="ok">
          Ready{info.ready?.gpu ? ` on ${info.ready.gpu}` : ''}
          {info.ready?.vram ? ` (${(info.ready.vram / 2 ** 30).toFixed(1)} GB)` : ''}. Choose “This PC” on the Generate page.
        </p>
      )}
      {info?.free_bytes != null && <p className={lowDisk ? 'err' : 'note'}>Free space on that drive: {fmtBytes(info.free_bytes)}{lowDisk ? ' (about 22 GB needed)' : ''}.</p>}

      {setup.running && (
        <div className="setup-progress">
          <p>
            <strong>
              Step {setup.step ?? 0} of {setup.total ?? 7}:
            </strong>{' '}
            {setup.label}
          </p>
          {setup.bar && (
            <>
              <div className="bar">
                <div style={{ width: `${pct ?? 0}%` }} />
              </div>
              <small>
                {setup.bar.label}: {fmtBytes(setup.bar.done)} of {fmtBytes(setup.bar.total)}
              </small>
            </>
          )}
          <pre className="setup-log">{setup.log.slice(-6).join('\n')}</pre>
          <p className="note">You can keep using the app. Closing the app stops setup; running it again resumes downloads where they stopped.</p>
        </div>
      )}
      {setup.error && !setup.running && <p className="err">Setup stopped: {setup.error}</p>}
      {setup.finished && !setup.running && !setup.error && <p className="ok">Setup finished.</p>}

      <div className="row">
        {!setup.running ? (
          <button className="btn primary small" onClick={() => void startSetup()} disabled={info ? !info.supported : true}>
            {info?.installed ? 'Repair / update' : setup.error ? 'Retry setup' : 'Set up this PC'}
          </button>
        ) : (
          <button className="btn danger small" onClick={() => void cancelSetup()}>Cancel setup</button>
        )}
        <button className="btn ghost small" onClick={() => void openLocalFolder()}>Open folder</button>
      </div>
      <label className="check">
        <input type="checkbox" checked={s.localKeepLoaded} onChange={(e) => settingsStore.set({ localKeepLoaded: e.target.checked })} />
        <span>Keep the model loaded for 5 minutes after a generation (faster back-to-back generations, but holds GPU and RAM meanwhile)</span>
      </label>
    </section>
  );
}
