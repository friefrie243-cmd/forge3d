import { useEffect, useState } from 'react';
import { OFFICIAL_SPACE, settingsStore, useSettings } from '../lib/settings';
import { DEFAULT_SETTINGS } from '../engine/types';
import { db } from '../lib/db';
import { fmtBytes } from '../lib/model';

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
