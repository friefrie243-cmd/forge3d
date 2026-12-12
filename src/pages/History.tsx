import { useEffect, useState } from 'react';
import { db, onDbChange, type DownloadRecord, type JobRecord } from '../lib/db';

export function History() {
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [dl, setDl] = useState<DownloadRecord[]>([]);
  useEffect(() => {
    const load = () => {
      db.listJobs().then(setJobs).catch(() => undefined);
      db.listDownloads().then(setDl).catch(() => undefined);
    };
    load();
    return onDbChange(load);
  }, []);
  const label = { running: 'Running', done: 'Done', error: 'Failed', cancelled: 'Cancelled' };

  return (
    <div className="page">
      <h1 className="page-title">Generation history</h1>
      {!jobs.length && <p className="muted">No generations yet.</p>}
      <div className="table">
        {jobs.map((j) => (
          <div key={j.id} className="tr">
            <div className="thumb small">{j.sourceThumb ? <img src={j.sourceThumb} alt="" /> : null}</div>
            <div className="grow">
              <strong>{new Date(j.createdAt).toLocaleString()}</strong>
              <span className="muted">
                {j.textured ? 'Textured' : 'Geometry'} · {j.settings.steps} steps · octree {j.settings.octreeResolution}
                {j.finishedAt ? ` · ${Math.round((j.finishedAt - j.createdAt) / 1000)} s total` : ''}
                {j.serverSeconds ? ` · ${Math.round(j.serverSeconds)} s on the server` : ''}
              </span>
              {j.error && <span className="err">{j.error}</span>}
            </div>
            <span className={`pill ${j.status}`}>{label[j.status]}</span>
            {j.assetId && <a className="btn ghost small" href={`#asset-${j.assetId}`}>Open</a>}
          </div>
        ))}
      </div>
      <h2 className="section-title">Downloads</h2>
      {!dl.length && <p className="muted">Nothing downloaded yet.</p>}
      <div className="table">
        {dl.map((d) => (
          <div key={d.id} className="tr">
            <div className="grow">
              <strong>{d.file}</strong>
              <span className="muted">{d.assetName} · {d.format.toUpperCase()} · {new Date(d.at).toLocaleString()}</span>
            </div>
            <a className="btn ghost small" href={`#asset-${d.assetId}`}>Open model</a>
          </div>
        ))}
      </div>
    </div>
  );
}
