import { useEffect, useState } from 'react';
import { db, type Asset } from '../lib/db';
import { exportAs, extractTextures, fmtBytes, inspect, loadGlb, optimize, ROBLOX, disposeTree, type ModelInfo } from '../lib/model';
import { safeName, saveBlob } from '../lib/download';
import { zip } from '../lib/zip';

export function useModelInfo(glb: Blob | undefined) {
  const [info, setInfo] = useState<ModelInfo | null>(null);
  useEffect(() => {
    let live = true;
    setInfo(null);
    if (glb)
      loadGlb(glb)
        .then((r) => {
          if (live) setInfo(inspect(r));
          disposeTree(r);
        })
        .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [glb]);
  return info;
}

export function AssetPanel({ asset, compact }: { asset: Asset; compact?: boolean }) {
  const info = useModelInfo(asset.glb);
  const optInfo = useModelInfo(asset.optimized?.glb);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [target, setTarget] = useState(ROBLOX.maxTriangles);
  const [texCap, setTexCap] = useState<number>(ROBLOX.maxTexture);
  const base = safeName(asset.name);
  const stats = asset.stats as { time?: Record<string, number>; number_of_faces?: number };

  async function act(label: string, fn: () => Promise<void>) {
    setBusy(label);
    setErr(null);
    try {
      await fn();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }
  const meta = (format: string) => ({ assetId: asset.id, assetName: asset.name, format });

  const downloadAs = (fmt: 'glb' | 'gltf' | 'obj', which: 'original' | 'optimized') =>
    act(`Exporting ${fmt.toUpperCase()}`, async () => {
      const src = which === 'optimized' ? asset.optimized!.glb : asset.glb;
      const suffix = which === 'optimized' ? '_optimized' : '';
      await saveBlob(await exportAs(src, fmt), `${base}${suffix}.${fmt}`, meta(fmt));
    });

  const textures = () =>
    act('Extracting textures', async () => {
      const maps = await extractTextures(asset.glb);
      if (!maps.length) throw new Error('This model has no texture maps.');
      await saveBlob(await zip(maps.map((m) => ({ name: `${base}_${m.name}.png`, blob: m.blob }))), `${base}_textures.zip`, meta('textures'));
    });

  const pkg = () =>
    act('Building package', async () => {
      const files: { name: string; blob: Blob }[] = [{ name: `${base}.glb`, blob: asset.glb }];
      if (asset.whiteGlb) files.push({ name: `${base}_untextured.glb`, blob: asset.whiteGlb });
      if (asset.optimized) files.push({ name: `${base}_optimized.glb`, blob: asset.optimized.glb });
      files.push({ name: `${base}.obj`, blob: await exportAs(asset.glb, 'obj') });
      for (const m of await extractTextures(asset.glb)) files.push({ name: `textures/${base}_${m.name}.png`, blob: m.blob });
      files.push({ name: `reference${asset.source.type === 'image/jpeg' ? '.jpg' : asset.source.type === 'image/webp' ? '.webp' : '.png'}`, blob: asset.source });
      files.push({
        name: 'info.json',
        blob: new Blob([JSON.stringify({ name: asset.name, created: new Date(asset.createdAt).toISOString(), engine: asset.engine, seed: asset.seed, settings: asset.settings, serverStats: asset.stats, aiGenerated: true, license: 'Generated with Tencent Hunyuan 3D 2.1 (Tencent Hunyuan 3D 2.1 Community License).' }, null, 2)], { type: 'application/json' }),
      });
      await saveBlob(await zip(files), `${base}_package.zip`, meta('package'));
    });

  const makeOptimized = () =>
    act('Optimizing', async () => {
      const r = await optimize(asset.glb, { targetTriangles: target, maxTexture: texCap || undefined, weld: false });
      const label = `${target.toLocaleString()} tri target${texCap ? `, ${texCap}px textures` : ''}`;
      await db.putAsset({ ...asset, optimized: { glb: r.glb, label, triangles: r.triangles, createdAt: Date.now() } });
    });

  return (
    <div className={`panel ${compact ? 'compact' : ''}`}>
      <dl className="facts">
        <div><dt>Created</dt><dd>{new Date(asset.createdAt).toLocaleString()}</dd></div>
        <div><dt>Format</dt><dd>GLB (glTF 2.0 binary){asset.stats?.coloring ? ', vertex colours from image' : asset.textured ? ', PBR' : ', untextured'}</dd></div>
        <div><dt>Triangles</dt><dd>{info ? info.triangles.toLocaleString() : '…'}</dd></div>
        <div><dt>Vertices</dt><dd>{info ? info.vertices.toLocaleString() : '…'}</dd></div>
        <div><dt>File size</dt><dd>{fmtBytes(asset.sizeBytes)}</dd></div>
        <div>
          <dt>Textures</dt>
          <dd>{info ? (info.textures.length ? info.textures.map((t) => `${t.slot} ${t.width}×${t.height}`).join(' · ') : 'None') : '…'}</dd>
        </div>
        {!compact && (
          <>
            <div><dt>Settings</dt><dd>{asset.settings.steps} steps · octree {asset.settings.octreeResolution} · guidance {asset.settings.guidanceScale} · seed {asset.seed}{asset.settings.removeBackground ? ' · background removed' : ''}</dd></div>
            {stats.time && <div><dt>GPU timings</dt><dd>{Object.entries(stats.time).filter(([k]) => k !== 'total').map(([k, v]) => `${k} ${Number(v).toFixed(1)} s`).join(' · ')}</dd></div>}
            <div><dt>Engine</dt><dd>{asset.engine}</dd></div>
          </>
        )}
      </dl>

      <div className="exports">
        <h3>Download</h3>
        <div className="row wrap">
          <button className="btn primary small" onClick={() => downloadAs('glb', 'original')} disabled={!!busy}>GLB</button>
          <button className="btn ghost small" onClick={() => downloadAs('gltf', 'original')} disabled={!!busy}>glTF</button>
          <button className="btn ghost small" onClick={() => downloadAs('obj', 'original')} disabled={!!busy}>OBJ</button>
          {asset.textured && !asset.stats?.coloring && <button className="btn ghost small" onClick={textures} disabled={!!busy}>Textures (PNG)</button>}
          <button className="btn ghost small" onClick={pkg} disabled={!!busy}>Full package (.zip)</button>
        </div>
        <small>FBX is not offered: there is no reliable in-browser FBX writer. Blender imports GLB directly (File, Import, glTF 2.0).</small>
      </div>

      {!compact && (
        <div className="exports">
          <h3>Game-ready copy</h3>
          <p className="note">Makes a separate lighter file by mesh decimation and texture downscaling. The original is kept untouched. This is decimation, not retopology: topology stays triangulated and irregular.</p>
          <div className="row wrap">
            <label className="field">
              <span>Target triangles</span>
              <input type="number" min={500} max={500000} step={500} value={target} onChange={(e) => setTarget(Math.max(500, +e.target.value || 500))} />
            </label>
            <label className="field">
              <span>Max texture</span>
              <select value={texCap} onChange={(e) => setTexCap(+e.target.value)}>
                <option value={0}>Keep original</option>
                <option value={2048}>2048 px</option>
                <option value={1024}>1024 px</option>
                <option value={512}>512 px</option>
              </select>
            </label>
            <button className="btn ghost small" onClick={() => (setTarget(ROBLOX.maxTriangles), setTexCap(ROBLOX.maxTexture))}>Roblox preset</button>
            <button className="btn primary small" onClick={makeOptimized} disabled={!!busy}>Create copy</button>
          </div>
          <small>Roblox limits: {ROBLOX.maxTriangles.toLocaleString()} triangles per MeshPart and {ROBLOX.maxTexture}×{ROBLOX.maxTexture} textures. Larger meshes are decimated by Studio on import.</small>
          {asset.optimized && (
            <div className="opt">
              <span>Optimized copy: {asset.optimized.triangles.toLocaleString()} triangles, {fmtBytes(asset.optimized.glb.size)}{optInfo?.textures.length ? `, ${optInfo.textures[0].width}px textures` : ''}</span>
              <div className="row">
                <button className="btn ghost small" onClick={() => downloadAs('glb', 'optimized')} disabled={!!busy}>Download GLB</button>
                <button className="btn ghost small" onClick={() => downloadAs('obj', 'optimized')} disabled={!!busy}>OBJ</button>
              </div>
            </div>
          )}
        </div>
      )}
      {busy && <div className="status-detail"><span className="spinner" /> {busy}</div>}
      {err && <div className="callout warn">{err}</div>}
    </div>
  );
}
