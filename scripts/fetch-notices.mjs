// Downloads Tencent's license and third-party notice files at build time so they always ship with the app
// (license section 3(a)). Fails the build if they cannot be fetched.
import { existsSync, writeFileSync } from 'node:fs';
const base = 'https://raw.githubusercontent.com/Tencent-Hunyuan/Hunyuan3D-2.1/main/';
const files = { 'LICENSE': 'public/LICENSE-Hunyuan3D-2.1.txt', 'Notice.txt': 'public/Notice-Hunyuan3D-2.1.txt' };
for (const [src, dest] of Object.entries(files)) {
  if (existsSync(dest)) continue;
  const r = await fetch(base + src);
  if (!r.ok) throw new Error(`Could not download ${src} (HTTP ${r.status})`);
  writeFileSync(dest, Buffer.from(await r.arrayBuffer()));
  console.log('fetched', dest);
}
