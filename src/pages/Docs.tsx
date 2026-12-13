import { OPERATOR_LEGAL_NAME, PRODUCT } from '../config';

export function Docs() {
  return (
    <div className="page narrow prose">
      <h1 className="page-title">Documentation</h1>

      <h2>How generation works</h2>
      <p>
        {PRODUCT} sends your image to a Hugging Face Space running the official Tencent Hunyuan3D 2.1 code and weights on
        ZeroGPU hardware (a 48 GB slice of an NVIDIA RTX Pro 6000 Blackwell). Two models run in sequence:
      </p>
      <ol>
        <li><b>Shape</b> (3.3B parameters) turns the image into a mesh. Measured: about 18 s.</li>
        <li><b>Paint</b> (2B parameters) renders the mesh from several views, generates matching PBR images and bakes them into texture maps. Measured: about 103 s.</li>
      </ol>
      <p>Nothing runs on your computer except the viewer and file conversions.</p>

      <h2>Free GPU limits</h2>
      <ul>
        <li>Hugging Face gives each free account 5 GPU-minutes a day (2 minutes without an account). A textured model uses about 2 minutes, so about 2 textured models a day per account.</li>
        <li>The allowance resets 24 hours after your first use that day.</li>
        <li>At busy times jobs wait in a shared queue. The status shows your real queue position.</li>
        <li>Geometry-only jobs cost about 20 s of GPU time.</li>
      </ul>

      <h2>Unlimited generation on your own PC (Windows app)</h2>
      <p>
        The Windows app can also run Hunyuan3D 2.1 shape generation on your own NVIDIA GPU (8 GB or more). Set it up once in Settings, This PC
        (about 15 GB download), then pick “This PC” on the Generate page. There is no account and no daily limit. The generator process starts when
        you press Generate, loads the model (this takes a while each time), makes the shape and then closes, so the GPU is only used while a model
        is being made. Local models can be coloured by projecting your image onto the shape (about a second, no extra download): the side shown in the image is sharp, hidden sides get softened colours, and there are no metal or roughness maps. Full Hunyuan3D AI texturing needs about 21 GB of GPU memory, more than most consumer cards have, so it stays on the Cloud GPU.
        Speed depends on your GPU and system memory; close games and other GPU-heavy apps while generating.
      </p>
      <h2>Getting good results</h2>
      <ul>
        <li>One object per image, fully in frame, not cropped.</li>
        <li>Plain or simple background; background removal handles the rest.</li>
        <li>Three-quarter view shows depth better than a flat side view. For firearms and knives a slightly angled side view works well.</li>
        <li>Hidden sides are invented by the model; the back of an object may not match the real thing.</li>
      </ul>

      <h2>Blender</h2>
      <p>File → Import → glTF 2.0 (.glb/.gltf). Materials import as Principled BSDF with base color, metallic and roughness maps connected.</p>

      <h2>Roblox Studio</h2>
      <ol>
        <li>Open the model and use <b>Game-ready copy</b> with the Roblox preset (20,000 triangles, 1024 px textures).</li>
        <li>In Studio: Home → Import 3D, choose the optimized GLB.</li>
        <li>Roblox decimates meshes over its limit automatically on import; making the copy yourself gives you control over the result.</li>
      </ol>

      <h2>What the optimizer does</h2>
      <p>
        It reduces triangles with mesh decimation (meshoptimizer) and can downscale textures. It does not retopologize: the result is still a
        triangulated mesh, suitable for props and game assets, not for animation-ready quad topology.
      </p>

      <h2>Formats</h2>
      <ul>
        <li><b>GLB</b>: primary format, geometry and textures in one file.</li>
        <li><b>glTF</b>: same content as JSON with embedded textures.</li>
        <li><b>OBJ</b>: geometry and UVs; download textures separately as PNGs.</li>
        <li><b>FBX</b>: not offered, because there is no reliable FBX writer that runs in the browser. Convert GLB to FBX in Blender if needed.</li>
      </ul>
    </div>
  );
}

export function Legal() {
  return (
    <div className="page narrow prose">
      <h1 className="page-title">Terms, license and acceptable use</h1>
      <p>
        <b>Provider.</b> {PRODUCT} is operated by {OPERATOR_LEGAL_NAME || <mark>operator name not set</mark>}. {PRODUCT} is not affiliated with,
        associated with, sponsored by or endorsed by Tencent.
      </p>
      <p>
        <b>Model license.</b> 3D generation uses Tencent Hunyuan 3D 2.1. Tencent Hunyuan 3D 2.1 is licensed under the Tencent Hunyuan 3D 2.1
        Community License Agreement, Copyright © 2025 Tencent. All Rights Reserved. The trademark rights of “Tencent Hunyuan” are owned by
        Tencent or its affiliate. Read the <a href="./LICENSE-Hunyuan3D-2.1.txt" target="_blank" rel="noreferrer">full license</a> and the{' '}
        <a href="./Notice-Hunyuan3D-2.1.txt" target="_blank" rel="noreferrer">third-party notices</a>.
      </p>
      <h2>Where the service is available</h2>
      <p>The license does not cover the European Union, the United Kingdom or South Korea. You may not use {PRODUCT} or its outputs there.</p>
      <h2>Use restrictions (binding)</h2>
      <p>By using {PRODUCT} you agree to the Tencent Hunyuan 3D 2.1 Acceptable Use Policy (Exhibit A of the license). In particular you may not use the service or its outputs:</p>
      <ul>
        <li>for military purposes;</li>
        <li>to break any law, harm yourself or others, or exploit or harm minors;</li>
        <li>to impersonate others, defame or harass, or create false information to harm others;</li>
        <li>to generate malware or content that harms electronic systems;</li>
        <li>to place generated content in public without clearly identifying it as machine-generated;</li>
        <li>to improve or train any other AI model (outputs may not be used as training data for other models);</li>
        <li>outside the Territory defined in the license.</li>
      </ul>
      <p>
        Texture generation builds on Stable Diffusion, whose CreativeML Open RAIL++-M license adds its own use-based restrictions, which also
        apply to you; see the third-party notices.
      </p>
      <h2>Your outputs</h2>
      <p>
        Tencent claims no rights in outputs you generate. You are responsible for your outputs and how you use them, including making sure your
        reference images do not infringe anyone's rights. Outputs are provided as is, without warranty.
      </p>
    </div>
  );
}
