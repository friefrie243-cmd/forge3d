"""Forge3D local generator.

Runs Tencent Hunyuan3D 2.1 shape generation on this computer's NVIDIA GPU.
The Forge3D app starts this process only when you generate and stops it afterwards,
so the GPU is idle the rest of the time.

Modes:
  --setup   download and verify the model weights, prepare background removal, check the GPU
  --serve   load the model and answer generation requests on 127.0.0.1

Every line meant for the app starts with "@@ " followed by one JSON object.
"""

import argparse
import hashlib
import io
import json
import os
import sys
import threading
import time
import traceback
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)  # bundled hy3dshape package (Tencent Hunyuan 3D 2.1, see LICENSE-Hunyuan3D-2.1.txt)

REPO = 'tencent/Hunyuan3D-2.1'
SUBFOLDER = 'hunyuan3d-dit-v2-1'
WEIGHTS = {
    # name: (size in bytes, sha256 or None) taken from the Hugging Face repository listing
    'config.yaml': (2078, None),
    'model.fp16.ckpt': (7366389768, '6b519fc7242f78e9b5f47ea4d55668fe3d944a2d27332f4ca68d29a6ff603f5e'),
}


def emit(kind, **data):
    data['type'] = kind
    sys.stdout.write('@@ ' + json.dumps(data) + '\n')
    sys.stdout.flush()


def model_dir(root):
    return os.path.join(root, 'models', REPO, SUBFOLDER)


def weights_present(root):
    d = model_dir(root)
    for name, (size, _sha) in WEIGHTS.items():
        p = os.path.join(d, name)
        if not os.path.isfile(p) or os.path.getsize(p) != size:
            return False
    return True


# ---------------------------------------------------------------- setup

def download_file(url, dest, size, sha, label):
    import requests

    part = dest + '.part'
    have = os.path.getsize(part) if os.path.exists(part) else 0
    if have > size:
        os.remove(part)
        have = 0
    if have < size:
        headers = {'Range': f'bytes={have}-'} if have else {}
        with requests.get(url, headers=headers, stream=True, timeout=60) as r:
            if have and r.status_code != 206:
                have = 0  # server ignored the range request, start over
            r.raise_for_status()
            mode = 'ab' if have else 'wb'
            last = 0.0
            with open(part, mode) as f:
                for chunk in r.iter_content(chunk_size=4 * 1024 * 1024):
                    f.write(chunk)
                    have += len(chunk)
                    now = time.time()
                    if now - last > 0.5:
                        emit('progress', stage='download', file=label, done=have, total=size)
                        last = now
        emit('progress', stage='download', file=label, done=have, total=size)
    if os.path.getsize(part) != size:
        raise RuntimeError(f'{label}: size {os.path.getsize(part)} does not match expected {size}; run setup again to resume')
    if sha:
        emit('stage', stage='verify', file=label)
        h = hashlib.sha256()
        done = 0
        last = 0.0
        with open(part, 'rb') as f:
            while True:
                b = f.read(8 * 1024 * 1024)
                if not b:
                    break
                h.update(b)
                done += len(b)
                if time.time() - last > 0.5:
                    emit('progress', stage='verify', file=label, done=done, total=size)
                    last = time.time()
        if h.hexdigest() != sha:
            os.remove(part)
            raise RuntimeError(f'{label}: checksum mismatch, the download was corrupted and has been deleted; run setup again')
    os.replace(part, dest)


def run_setup(root):
    import torch

    emit('stage', stage='gpu')
    if not torch.cuda.is_available():
        raise RuntimeError('PyTorch cannot see an NVIDIA GPU. Update your NVIDIA driver (version 550 or newer) and run setup again.')
    props = torch.cuda.get_device_properties(0)
    emit('gpu', name=props.name, vram=props.total_memory)

    d = model_dir(root)
    os.makedirs(d, exist_ok=True)
    for name, (size, sha) in WEIGHTS.items():
        dest = os.path.join(d, name)
        if os.path.isfile(dest) and os.path.getsize(dest) == size:
            emit('progress', stage='download', file=name, done=size, total=size)
            continue
        url = f'https://huggingface.co/{REPO}/resolve/main/{SUBFOLDER}/{name}'
        download_file(url, dest, size, sha, name)

    emit('stage', stage='rembg')
    from rembg import new_session
    new_session('u2net')  # downloads u2net.onnx into U2NET_HOME once

    with open(os.path.join(root, 'ready.json'), 'w') as f:
        json.dump({'model': f'{REPO}/{SUBFOLDER}', 'gpu': props.name, 'vram': props.total_memory, 'time': time.time()}, f)
    emit('done')


# ---------------------------------------------------------------- model

class Cancelled(Exception):
    pass


class Generator:
    def __init__(self, root):
        self.root = root
        self.state = 'loading'
        self.error = None
        self.pipe = None
        self.rembg = None
        self.gpu = None
        self.lock = threading.Lock()
        self.cancel = threading.Event()
        self.results = {}

    def load(self):
        try:
            import torch
            import yaml
            from hy3dshape.pipelines import Hunyuan3DDiTFlowMatchingPipeline
            from hy3dshape.utils.misc import instantiate_from_config
            from hy3dshape.rembg import BackgroundRemover

            t0 = time.time()
            if torch.cuda.is_available():
                device = 'cuda'
                props = torch.cuda.get_device_properties(0)
                self.gpu = {'name': props.name, 'vram': props.total_memory}
            else:
                device = 'cpu'
                self.gpu = None

            d = model_dir(self.root)
            with open(os.path.join(d, 'config.yaml')) as f:
                config = yaml.safe_load(f)

            # Build the networks directly in half precision so system RAM holds one copy of the
            # weights (about 7 GB) instead of a float32 copy (about 14 GB).
            torch.set_default_dtype(torch.float16)
            try:
                model = instantiate_from_config(config['model'])
                vae = instantiate_from_config(config['vae'])
                conditioner = instantiate_from_config(config['conditioner'])
            finally:
                torch.set_default_dtype(torch.float32)

            ckpt_path = os.path.join(d, 'model.fp16.ckpt')
            try:
                ckpt = torch.load(ckpt_path, map_location='cpu', weights_only=True, mmap=True)
            except RuntimeError:
                ckpt = torch.load(ckpt_path, map_location='cpu', weights_only=True)
            model.load_state_dict(ckpt['model'])
            vae.load_state_dict(ckpt['vae'], strict=False)
            if 'conditioner' in ckpt:
                conditioner.load_state_dict(ckpt['conditioner'])
            del ckpt

            pipe = Hunyuan3DDiTFlowMatchingPipeline(
                vae=vae,
                model=model,
                scheduler=instantiate_from_config(config['scheduler']),
                conditioner=conditioner,
                image_processor=instantiate_from_config(config['image_processor']),
                device='cpu',
                dtype=torch.float16,
                from_pretrained_kwargs=dict(model_path=REPO, subfolder=SUBFOLDER, use_safetensors=False,
                                            variant='fp16', dtype=torch.float16, device=device),
            )
            if device == 'cuda':
                # Keep only the part that is currently running on the GPU (image encoder, then the
                # 3.3B diffusion model, then the shape decoder). Fits 8 GB cards.
                pipe.enable_model_cpu_offload(device='cuda')
                pipe.device = torch.device('cuda')
            pipe.enable_flashvdm(mc_algo='mc')
            self.pipe = pipe
            self.rembg = BackgroundRemover()
            self.state = 'ready'
            emit('loaded', seconds=round(time.time() - t0, 1), device=device, gpu=self.gpu)
        except Exception as e:  # reported to the app, never hidden
            self.state = 'error'
            self.error = f'{type(e).__name__}: {e}'
            traceback.print_exc()
            emit('error', message=self.error)

    def generate(self, image_bytes, p, send):
        import torch
        from PIL import Image
        from hy3dshape.pipelines import export_to_trimesh
        from hy3dshape.postprocessors import FloaterRemover, DegenerateFaceRemover, FaceReducer

        with self.lock:
            self.cancel.clear()
            t0 = time.time()
            image = Image.open(io.BytesIO(image_bytes))
            image.load()
            if p['remove_bg'] or image.mode == 'RGB':
                send({'type': 'stage', 'stage': 'background'})
                image = self.rembg(image.convert('RGB'))

            steps = p['steps']

            def on_step(i, _t, _out):
                if self.cancel.is_set():
                    raise Cancelled()
                send({'type': 'step', 'i': i + 1, 'n': steps})

            send({'type': 'stage', 'stage': 'shape'})
            generator = torch.Generator().manual_seed(p['seed'])
            outputs = self.pipe(
                image=image,
                num_inference_steps=steps,
                guidance_scale=p['guidance'],
                generator=generator,
                octree_resolution=p['octree'],
                num_chunks=p['chunks'],
                output_type='mesh',
                enable_pbar=False,
                callback=on_step,
                callback_steps=1,
            )
            send({'type': 'stage', 'stage': 'cleanup'})
            mesh = export_to_trimesh(outputs)[0]
            mesh = FloaterRemover()(mesh)
            mesh = DegenerateFaceRemover()(mesh)
            if p['faces'] > 0 and mesh.faces.shape[0] > p['faces']:
                mesh = FaceReducer()(mesh, max_facenum=p['faces'])
            buf = io.BytesIO()
            mesh.export(buf, file_type='glb')
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
            rid = uuid.uuid4().hex
            self.results = {rid: buf.getvalue()}  # keep only the latest result
            send({'type': 'done', 'id': rid, 'faces': int(mesh.faces.shape[0]),
                  'vertices': int(mesh.vertices.shape[0]), 'seconds': round(time.time() - t0, 1),
                  'seed': p['seed']})


# ---------------------------------------------------------------- http

def make_handler(gen, server_ref):
    class Handler(BaseHTTPRequestHandler):
        protocol_version = 'HTTP/1.1'

        def log_message(self, fmt, *args):
            pass

        def cors(self):
            self.send_header('Access-Control-Allow-Origin', '*')
            self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
            self.send_header('Access-Control-Allow-Headers', 'Content-Type')
            self.send_header('Access-Control-Allow-Private-Network', 'true')

        def json(self, code, obj):
            body = json.dumps(obj).encode()
            self.send_response(code)
            self.cors()
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_OPTIONS(self):
            self.send_response(204)
            self.cors()
            self.send_header('Content-Length', '0')
            self.end_headers()

        def do_GET(self):
            u = urlparse(self.path)
            if u.path == '/status':
                return self.json(200, {'state': gen.state, 'error': gen.error, 'gpu': gen.gpu})
            if u.path.startswith('/result/'):
                data = gen.results.get(u.path.split('/')[-1])
                if data is None:
                    return self.json(404, {'error': 'no such result'})
                self.send_response(200)
                self.cors()
                self.send_header('Content-Type', 'model/gltf-binary')
                self.send_header('Content-Length', str(len(data)))
                self.end_headers()
                self.wfile.write(data)
                return
            self.json(404, {'error': 'not found'})

        def do_POST(self):
            u = urlparse(self.path)
            length = int(self.headers.get('Content-Length') or 0)
            body = self.rfile.read(length) if length else b''
            if u.path == '/cancel':
                gen.cancel.set()
                return self.json(200, {'ok': True})
            if u.path == '/shutdown':
                self.json(200, {'ok': True})
                threading.Thread(target=server_ref[0].shutdown, daemon=True).start()
                return
            if u.path != '/generate':
                return self.json(404, {'error': 'not found'})
            q = {k: v[0] for k, v in parse_qs(u.query).items()}

            def num(key, default, lo, hi, cast=int):
                try:
                    v = cast(q.get(key, default))
                except ValueError:
                    v = default
                return max(lo, min(hi, v))

            p = {
                'steps': num('steps', 30, 1, 100),
                'guidance': num('guidance', 5.0, 0.1, 20.0, float),
                'octree': num('octree', 256, 64, 512),
                'chunks': num('chunks', 8000, 1000, 200000),
                'seed': num('seed', 1234, 0, 2**31 - 1),
                'faces': num('faces', 0, 0, 2000000),
                'remove_bg': q.get('removeBg', '1') == '1',
            }

            self.send_response(200)
            self.cors()
            self.send_header('Content-Type', 'application/x-ndjson')
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Transfer-Encoding', 'chunked')
            self.end_headers()

            def send(obj):
                line = (json.dumps(obj) + '\n').encode()
                self.wfile.write(f'{len(line):X}\r\n'.encode() + line + b'\r\n')
                self.wfile.flush()

            try:
                if gen.state == 'loading':
                    send({'type': 'stage', 'stage': 'loading'})
                    while gen.state == 'loading':
                        time.sleep(0.5)
                if gen.state != 'ready':
                    send({'type': 'error', 'message': gen.error or 'model failed to load'})
                else:
                    gen.generate(body, p, send)
            except Cancelled:
                send({'type': 'cancelled'})
            except Exception as e:
                traceback.print_exc()
                msg = f'{type(e).__name__}: {e}'
                if 'out of memory' in str(e).lower():
                    msg = ('The GPU ran out of memory. Close games or other GPU-heavy apps, or lower the '
                           'quality setting, then try again. (' + msg + ')')
                try:
                    send({'type': 'error', 'message': msg})
                except Exception:
                    pass
            try:
                self.wfile.write(b'0\r\n\r\n')
                self.wfile.flush()
            except Exception:
                pass

    return Handler


def run_serve(root, port):
    gen = Generator(root)
    server_ref = [None]
    server = ThreadingHTTPServer(('127.0.0.1', port), make_handler(gen, server_ref))
    server_ref[0] = server
    emit('listening', port=server.server_address[1])
    threading.Thread(target=gen.load, daemon=True).start()
    server.serve_forever()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--root', required=True, help='Forge3D local data folder')
    ap.add_argument('--setup', action='store_true')
    ap.add_argument('--serve', action='store_true')
    ap.add_argument('--port', type=int, default=0)
    a = ap.parse_args()
    os.environ.setdefault('U2NET_HOME', os.path.join(a.root, 'models', 'u2net'))
    os.environ.setdefault('HF_HUB_DISABLE_TELEMETRY', '1')
    try:
        if a.setup:
            run_setup(a.root)
        elif a.serve:
            if not weights_present(a.root):
                emit('error', message='Model files are missing. Run setup in Forge3D Settings.')
                sys.exit(2)
            run_serve(a.root, a.port)
        else:
            ap.error('choose --setup or --serve')
    except Exception as e:
        traceback.print_exc()
        emit('error', message=f'{type(e).__name__}: {e}')
        sys.exit(1)


if __name__ == '__main__':
    main()
