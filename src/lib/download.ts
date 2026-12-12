// Saving files. In the browser this triggers a normal download. In the Tauri desktop app it opens a native
// "Save as" dialog and writes the file where the user chooses.

import { db } from './db';

export const isDesktop = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

export function safeName(s: string) {
  return (s.trim() || 'model').replace(/[^\p{L}\p{N} _.-]+/gu, '').replace(/\s+/g, '_').slice(0, 80);
}

async function saveDesktop(blob: Blob, file: string): Promise<boolean> {
  const { save } = await import('@tauri-apps/plugin-dialog');
  const { writeFile } = await import('@tauri-apps/plugin-fs');
  const ext = file.split('.').pop() ?? '';
  const path = await save({ defaultPath: file, filters: ext ? [{ name: ext.toUpperCase(), extensions: [ext] }] : [] });
  if (!path) return false; // user cancelled
  await writeFile(path, new Uint8Array(await blob.arrayBuffer()));
  return true;
}

export async function saveBlob(blob: Blob, file: string, meta?: { assetId: string; assetName: string; format: string }) {
  if (isDesktop()) {
    if (!(await saveDesktop(blob, file))) return;
  } else {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = file;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
  if (meta) await db.addDownload({ id: crypto.randomUUID(), at: Date.now(), file, ...meta });
}
