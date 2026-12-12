// Fetches Tencent's hy3dshape package (Hunyuan3D 2.1 shape generation code) at a pinned commit into
// src-tauri/resources/local so the Windows app can run it locally. Every file is checked against the
// SHA-256 recorded in vendor-hy3dshape.json; the build fails on any mismatch.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const COMMIT = '82920d643c0dc2f7bfd7255f45f62d386edfe60c';
const base = `https://raw.githubusercontent.com/Tencent-Hunyuan/Hunyuan3D-2.1/${COMMIT}/`;
const dest = 'src-tauri/resources/local';
const manifest = JSON.parse(readFileSync('scripts/vendor-hy3dshape.json', 'utf8'));
const upstream = (p) => (p === 'LICENSE-Hunyuan3D-2.1.txt' ? 'LICENSE' : p === 'Notice-Hunyuan3D-2.1.txt' ? 'Notice.txt' : `hy3dshape/${p}`);
const sha = (b) => createHash('sha256').update(b).digest('hex');

let fetched = 0;
for (const [p, want] of Object.entries(manifest)) {
  const out = join(dest, p);
  if (existsSync(out) && sha(readFileSync(out)) === want) continue;
  const r = await fetch(base + upstream(p));
  if (!r.ok) throw new Error(`Could not download ${upstream(p)} (HTTP ${r.status})`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (sha(buf) !== want) throw new Error(`Checksum mismatch for ${upstream(p)}`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, buf);
  fetched++;
}
console.log(`hy3dshape: ${Object.keys(manifest).length} files verified (${fetched} downloaded)`);
