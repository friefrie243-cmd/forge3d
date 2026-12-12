---
title: Forge3D
emoji: 🧊
colorFrom: gray
colorTo: red
sdk: static
app_build_command: npm run build
app_file: dist/index.html
pinned: false
license: other
short_description: Image to textured 3D models with Hunyuan3D 2.1
---

# Forge3D

Image to textured 3D models, as a website and a Windows desktop app. Generation runs remotely with
**Tencent Hunyuan3D 2.1** (Shape + Paint) on Hugging Face ZeroGPU. Nothing runs on the user's GPU.

## How it works

```
Website (static) ─┐                      ┌─ Hunyuan3D 2.1 Space on Hugging Face ZeroGPU (48 GB)
                  ├─ /upload, /queue ────┤   Shape ≈ 18 s, Paint ≈ 103 s (measured 2026-12-12)
Windows app ──────┘   user's HF token    └─ returns GLB (PBR: base color, metallic, roughness)
        │
        └─ local library in IndexedDB (models, history, downloads), exports done on-device
```

* GPU time is charged by Hugging Face to each user's own free account (5 GPU-minutes a day, about 2 textured models).
  Anonymous users get 2 minutes, enough for geometry-only models.
* The default engine is Tencent's public Space (`https://tencent-hunyuan3d-2-1.hf.space`). Any Space running the
  official Hunyuan3D 2.1 Gradio app can be set in Settings.
* All engine code is in `src/engine/`; add another engine by implementing the `Engine` interface.

## Develop

```bash
npm install
npm run dev          # website at http://localhost:5173
npm run build        # static site in dist/
npx tauri dev        # desktop app (needs Rust + platform WebView deps)
npx tauri build      # desktop installer for the current OS
```

The Windows installer is built by `.github/workflows/desktop.yml` on GitHub's free Windows runners
(Actions tab, "Windows desktop build", Run workflow; or push a `v*` tag).

## Deploy the website (free)

`dist/` is a static site. Any static host works: Cloudflare Pages, GitHub Pages, or a static Hugging Face Space.
Block the EU, UK and South Korea at the host (license territory), for example with a Cloudflare WAF country rule.

## Before a public launch

* Set `OPERATOR_LEGAL_NAME` and `CONTACT` in `src/config.ts` (license section 3(e)).
* Review the terms page (`src/pages/Docs.tsx`, `Legal`) with a lawyer.

## License

Forge3D's own code: choose your license. It does not include the Hunyuan3D weights; it calls a remote Space.
Tencent Hunyuan 3D 2.1 is licensed under the Tencent Hunyuan 3D 2.1 Community License Agreement,
Copyright © 2025 Tencent. All Rights Reserved. The trademark rights of "Tencent Hunyuan" are owned by Tencent or its
affiliate. See `public/LICENSE-Hunyuan3D-2.1.txt`, `public/Notice-Hunyuan3D-2.1.txt` and `NOTICE.txt`.
Forge3D is not affiliated with, sponsored by or endorsed by Tencent.
