import { useEffect, useState } from 'react';
import { Viewer } from '../components/Viewer';
import { useAssets } from './Assets';
import { useRelease } from '../lib/release';

export function Home() {
  const assets = useAssets();
  const latest = assets?.[0];
  const rel = useRelease();
  const [demo, setDemo] = useState<Blob | null>(null);
  useEffect(() => {
    if (latest) setDemo(latest.glb);
  }, [latest]);

  return (
    <div className="page home">
      <section className="hero">
        <div className="hero-copy">
          <h1>From one image to a textured, game-ready 3D model.</h1>
          <p>
            Upload a reference photo or concept of a weapon, prop, accessory or character piece. Get back a mesh with PBR textures
            you can open in Blender, Roblox Studio or any engine.
          </p>
          <div className="row">
            <a className="btn primary big" href="#generate">Start generating</a>
            {rel?.windows ? (
              <a className="btn ghost big" href={rel.windows}>Download for Windows</a>
            ) : (
              <a className="btn ghost big" href="#docs">How it works</a>
            )}
          </div>
          <ul className="facts-inline">
            <li><b>PBR textures</b> base color, metallic, roughness</li>
            <li><b>GLB, glTF, OBJ</b> plus texture PNGs</li>
            <li><b>Free</b> runs on Hugging Face GPUs, nothing to install</li>
            {rel?.windows && <li><b>Windows app</b> version {rel.version}, same features</li>}
          </ul>
        </div>
        <div className="hero-view">
          {demo ? <Viewer glb={demo} /> : <HeroSteps />}
        </div>
      </section>
      <section className="steps-row">
        {[
          ['1', 'Upload', 'One object, clean background, three-quarter view works best.'],
          ['2', 'Generate', 'Hunyuan3D 2.1 builds the shape in about 20 s, then paints PBR textures in about 2 minutes.'],
          ['3', 'Inspect', 'Orbit, check wireframe and each material map before you export.'],
          ['4', 'Export', 'GLB for Blender and engines, or a decimated copy sized for Roblox.'],
        ].map(([n, t, d]) => (
          <div key={n} className="step">
            <span className="num">{n}</span>
            <strong>{t}</strong>
            <p>{d}</p>
          </div>
        ))}
      </section>
    </div>
  );
}

function HeroSteps() {
  return (
    <div className="hero-empty">
      <svg viewBox="0 0 200 200" aria-hidden="true">
        <path d="M100 20 170 60v80l-70 40-70-40V60z" fill="none" stroke="currentColor" strokeWidth="2" opacity=".5" />
        <path d="M100 20v80M30 60l70 40 70-40M100 100v80" fill="none" stroke="var(--accent)" strokeWidth="2" />
      </svg>
      <p>Your latest model will spin here.</p>
    </div>
  );
}
