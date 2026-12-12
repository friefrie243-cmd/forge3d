import { useEffect, useState } from 'react';
import { isDesktop } from './download';

export interface Release {
  version: string;
  windows?: string; // direct download URL of the Windows installer
  page?: string;
}

// release.json sits next to index.html on the website, so the installer link can change without a rebuild.
export function useRelease() {
  const [r, setR] = useState<Release | null>(null);
  useEffect(() => {
    if (isDesktop()) return;
    fetch('./release.json', { cache: 'no-store' })
      .then((x) => (x.ok ? x.json() : null))
      .then((j) => j?.windows && setR(j))
      .catch(() => undefined);
  }, []);
  return r;
}
