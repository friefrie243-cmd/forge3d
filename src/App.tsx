import { useEffect, useState } from 'react';
import { OPERATOR_LEGAL_NAME, PRODUCT } from './config';
import { Home } from './pages/Home';
import { Generate } from './pages/Generate';
import { Assets, AssetDetail } from './pages/Assets';
import { History } from './pages/History';
import { SettingsPage } from './pages/Settings';
import { Docs, Legal } from './pages/Docs';
import { useRelease } from './lib/release';

const NAV = [
  ['home', 'Home'],
  ['generate', 'Generate'],
  ['assets', 'My Assets'],
  ['history', 'History'],
  ['settings', 'Settings'],
  ['docs', 'Docs'],
] as const;

function useRoute() {
  const read = () => location.hash.replace(/^#/, '') || 'home';
  const [r, setR] = useState(read);
  useEffect(() => {
    const f = () => {
      setR(read());
      window.scrollTo(0, 0);
    };
    addEventListener('hashchange', f);
    return () => removeEventListener('hashchange', f);
  }, []);
  return r;
}

export function App() {
  const route = useRoute();
  const [menu, setMenu] = useState(false);
  const rel = useRelease();
  const top = route.startsWith('asset-') ? 'assets' : route;
  let page: JSX.Element;
  if (route.startsWith('asset-')) page = <AssetDetail id={route.slice(6)} />;
  else
    page =
      {
        home: <Home />,
        generate: <Generate />,
        assets: <Assets />,
        history: <History />,
        settings: <SettingsPage />,
        docs: <Docs />,
        legal: <Legal />,
      }[route] ?? <Home />;

  return (
    <div className="app">
      <header className="nav">
        <a className="brand" href="#home">
          <img src="./icon.svg" alt="" width={26} height={26} />
          <span>{PRODUCT}</span>
        </a>
        <button className="menu-btn" aria-expanded={menu} onClick={() => setMenu(!menu)}>Menu</button>
        <nav className={menu ? 'open' : ''} onClick={() => setMenu(false)}>
          {NAV.map(([id, label]) => (
            <a key={id} href={`#${id}`} className={top === id ? 'active' : ''}>{label}</a>
          ))}
        </nav>
        {rel?.windows && <a className="btn ghost small nav-cta" href={rel.windows}>Windows app</a>}
        <a className="btn primary small nav-cta" href="#generate">New model</a>
      </header>
      <main>{page}</main>
      <footer className="foot">
        <div>
          {PRODUCT} is operated by {OPERATOR_LEGAL_NAME || <mark>operator name not set</mark>}. Not affiliated with, sponsored by or endorsed by Tencent.
        </div>
        <div>
          3D generation uses Tencent Hunyuan 3D 2.1 under the{' '}
          <a href="./LICENSE-Hunyuan3D-2.1.txt" target="_blank" rel="noreferrer">Tencent Hunyuan 3D 2.1 Community License</a>.{' '}
          <a href="#legal">Terms and acceptable use</a> · Not available in the EU, UK or South Korea · Outputs are AI-generated.
        </div>
      </footer>
    </div>
  );
}
