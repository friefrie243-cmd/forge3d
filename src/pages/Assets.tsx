import { useEffect, useMemo, useState } from 'react';
import { db, onDbChange, type Asset } from '../lib/db';
import { Viewer } from '../components/Viewer';
import { AssetPanel } from '../components/AssetPanel';
import { fmtBytes, thumbnail } from '../lib/model';

const tried = new Set<string>();
export function useAssets() {
  const [assets, setAssets] = useState<Asset[] | null>(null);
  useEffect(() => {
    const load = () =>
      db
        .listAssets()
        .then((list) => {
          setAssets(list);
          // backfill thumbnails one at a time (e.g. for models saved before a thumbnail could be rendered)
          const missing = list.find((a) => !a.thumb && !tried.has(a.id));
          if (missing) {
            tried.add(missing.id);
            thumbnail(missing.glb).then((thumb) => db.putAsset({ ...missing, thumb })).catch(() => undefined);
          }
        })
        .catch(() => setAssets([]));
    load();
    return onDbChange(load);
  }, []);
  return assets;
}

const FOLDERS_KEY = 'forge3d.folders';
function loadFolders(): string[] {
  try {
    return JSON.parse(localStorage.getItem(FOLDERS_KEY) || '[]');
  } catch {
    return [];
  }
}

export function Assets() {
  const assets = useAssets();
  const [q, setQ] = useState('');
  const [folder, setFolder] = useState<string>('*');
  const [made, setMade] = useState<string[]>(loadFolders);
  const folders = useMemo(() => [...new Set([...made, ...(assets ?? []).map((a) => a.folder).filter(Boolean)])].sort(), [assets, made]);
  const shown = (assets ?? []).filter((a) => (folder === '*' || a.folder === folder) && a.name.toLowerCase().includes(q.trim().toLowerCase()));
  const total = (assets ?? []).reduce((n, a) => n + a.sizeBytes + (a.optimized?.glb.size ?? 0), 0);

  function newFolder() {
    const name = (document.getElementById('nf') as HTMLInputElement).value.trim().slice(0, 40);
    if (!name || folders.includes(name)) return;
    const next = [...made, name];
    setMade(next);
    try {
      localStorage.setItem(FOLDERS_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
    (document.getElementById('nf') as HTMLInputElement).value = '';
  }

  return (
    <div className="page">
      <div className="page-head">
        <h1 className="page-title">My Assets</h1>
        <span className="muted">{assets ? `${assets.length} models · ${fmtBytes(total)} on this device` : ''}</span>
      </div>
      <div className="lib">
        <aside className="folders">
          <button className={folder === '*' ? 'on' : ''} onClick={() => setFolder('*')}>All models</button>
          <button className={folder === '' ? 'on' : ''} onClick={() => setFolder('')}>Unfiled</button>
          {folders.map((f) => (
            <button key={f} className={folder === f ? 'on' : ''} onClick={() => setFolder(f)}>{f}</button>
          ))}
          <div className="row">
            <input id="nf" placeholder="New folder" onKeyDown={(e) => e.key === 'Enter' && newFolder()} />
            <button className="btn ghost small" onClick={newFolder}>Add</button>
          </div>
        </aside>
        <div className="lib-main">
          <input className="search" type="search" placeholder="Search models" value={q} onChange={(e) => setQ(e.target.value)} />
          {assets && !assets.length && (
            <div className="empty">
              <p>No models yet.</p>
              <a className="btn primary" href="#generate">Generate your first model</a>
            </div>
          )}
          <div className="grid">
            {shown.map((a) => (
              <a key={a.id} className="card" href={`#asset-${a.id}`}>
                <div className="thumb">{a.thumb ? <img src={a.thumb} alt="" loading="lazy" /> : <span>3D</span>}</div>
                <div className="card-body">
                  <strong>{a.name}</strong>
                  <span>{new Date(a.createdAt).toLocaleDateString()} · {a.textured ? 'Textured' : 'Geometry'} · {fmtBytes(a.sizeBytes)}</span>
                </div>
              </a>
            ))}
          </div>
          <p className="note">Models are stored in this browser or desktop app. Download anything you want to keep long term; clearing site data removes the library.</p>
        </div>
      </div>
    </div>
  );
}

export function AssetDetail({ id }: { id: string }) {
  const assets = useAssets();
  const asset = assets?.find((a) => a.id === id);
  const [view, setView] = useState<'original' | 'untextured' | 'optimized'>('original');
  const [confirm, setConfirm] = useState(false);
  const folders = useMemo(() => [...new Set([...loadFolders(), ...(assets ?? []).map((a) => a.folder).filter(Boolean)])].sort(), [assets]);
  if (!assets) return <div className="page"><span className="spinner" /></div>;
  if (!asset)
    return (
      <div className="page empty">
        <p>That model is not in this library.</p>
        <a className="btn ghost" href="#assets">Back to My Assets</a>
      </div>
    );
  const glb = view === 'optimized' && asset.optimized ? asset.optimized.glb : view === 'untextured' && asset.whiteGlb ? asset.whiteGlb : asset.glb;

  return (
    <div className="page detail">
      <div className="page-head">
        <a href="#assets" className="back">← My Assets</a>
        <input className="title-input" defaultValue={asset.name} aria-label="Model name" maxLength={80}
          onBlur={(e) => e.target.value.trim() && e.target.value !== asset.name && db.putAsset({ ...asset, name: e.target.value.trim() })} />
        <select value={asset.folder} onChange={(e) => db.putAsset({ ...asset, folder: e.target.value })} aria-label="Folder">
          <option value="">No folder</option>
          {folders.map((f) => <option key={f} value={f}>{f}</option>)}
        </select>
        {confirm ? (
          <span className="row">
            <span className="muted">Delete for good?</span>
            <button className="btn danger small" onClick={async () => (await db.deleteAsset(asset.id), (location.hash = '#assets'))}>Delete</button>
            <button className="btn ghost small" onClick={() => setConfirm(false)}>Keep</button>
          </span>
        ) : (
          <button className="btn ghost small" onClick={() => setConfirm(true)}>Delete</button>
        )}
      </div>
      <div className="detail-grid">
        <div>
          {(asset.whiteGlb || asset.optimized) && (
            <div className="seg version">
              <button className={view === 'original' ? 'on' : ''} onClick={() => setView('original')}>Original</button>
              {asset.whiteGlb && <button className={view === 'untextured' ? 'on' : ''} onClick={() => setView('untextured')}>Untextured</button>}
              {asset.optimized && <button className={view === 'optimized' ? 'on' : ''} onClick={() => setView('optimized')}>Optimized</button>}
            </div>
          )}
          <Viewer glb={glb} />
          <div className="ref">
            <span>Reference image</span>
            <RefImage blob={asset.source} />
          </div>
        </div>
        <AssetPanel asset={asset} />
      </div>
    </div>
  );
}

function RefImage({ blob }: { blob: Blob }) {
  const [u, setU] = useState<string>();
  useEffect(() => {
    const x = URL.createObjectURL(blob);
    setU(x);
    return () => URL.revokeObjectURL(x);
  }, [blob]);
  return u ? <img src={u} alt="Reference" /> : null;
}
