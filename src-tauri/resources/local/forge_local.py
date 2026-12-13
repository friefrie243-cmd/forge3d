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
import faulthandler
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


def log(msg):
    sys.stderr.write(time.strftime('%H:%M:%S ') + msg + '\n')
    sys.stderr.flush()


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
        self.dit_sd = None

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

            ckpt_path = os.path.join(d, 'model.fp16.ckpt')
            log('reading checkpoint (memory-mapped)')
            try:
                ckpt = torch.load(ckpt_path, map_location='cpu', weights_only=True, mmap=True)
            except RuntimeError:
                log('memory-mapping not possible, reading the whole file')
                ckpt = torch.load(ckpt_path, map_location='cpu', weights_only=True)

            # The 3.3B diffusion model and the image encoder are created as empty shells and then
            # pointed directly at the memory-mapped half-precision weights (assign=True). That avoids a
            # second 7 GB copy in RAM and skips random initialisation, which matters on 16 GB PCs.
            log('building diffusion model')
            with torch.device('meta'):
                model = instantiate_from_config(config['model'])
                conditioner = instantiate_from_config(config['conditioner'])
            model.load_state_dict(ckpt['model'], assign=True)
            self.dit_sd = ckpt['model']  # stays memory-mapped; used to re-point the model after each run
            if 'conditioner' in ckpt:
                conditioner.load_state_dict(ckpt['conditioner'], assign=True)
            log('building shape decoder')
            torch.set_default_dtype(torch.float16)
            try:
                vae = instantiate_from_config(config['vae'])  # small; has computed buffers, so built normally
            finally:
                torch.set_default_dtype(torch.float32)
            vae.load_state_dict(ckpt['vae'], strict=False)
            del ckpt
            leftovers = [n for m in (model, conditioner) for n, t in list(m.named_parameters()) + list(m.named_buffers()) if t.is_meta]
            if leftovers:
                raise RuntimeError(f'weights missing for: {leftovers[:5]}')
            model.to(dtype=torch.float16)
            conditioner.to(dtype=torch.float16)
            log('model ready on CPU')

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
            if device == 'cuda' or os.environ.get('FORGE_OFFLOAD_DEVICE'):
                self._install_offload(pipe, model, conditioner, vae)
            pipe.enable_flashvdm(mc_algo='mc')
            self.pipe = pipe
            self.rembg = BackgroundRemover()
            self.state = 'ready'
            log(f'loaded in {time.time() - t0:.1f}s on {device}')
            emit('loaded', seconds=round(time.time() - t0, 1), device=device, gpu=self.gpu)
        except Exception as e:  # reported to the app, never hidden
            self.state = 'error'
            self.error = f'{type(e).__name__}: {e}'
            traceback.print_exc()
            emit('error', message=self.error)

    def _install_offload(self, pipe, model, conditioner, vae):
        """Keep only the running part on the GPU, without ever copying the 6.6 GB model back into RAM.

        image encoder (0.6 GB) -> diffusion model (6.6 GB, loaded straight from the memory-mapped
        checkpoint) -> shape decoder (0.6 GB). When the decoder starts, the diffusion model's GPU copy
        is simply dropped; the next run re-points it at the mapped file.
        """
        import torch
        cuda = torch.device(os.environ.get('FORGE_OFFLOAD_DEVICE', 'cuda'))  # override only for tests

        def to_cuda(x):
            if isinstance(x, torch.Tensor):
                return x.to(cuda)
            if isinstance(x, dict):
                return {k: to_cuda(v) for k, v in x.items()}
            if isinstance(x, (list, tuple)):
                return type(x)(to_cuda(v) for v in x)
            return x

        def before_conditioner(mod, args, kwargs):
            mod.to(cuda)
            return to_cuda(args), to_cuda(kwargs)

        blocks = model.blocks  # the 21 transformer blocks hold almost all of the 3.3B parameters
        state = {'placed': False, 'streamed': []}
        reserve = int(float(os.environ.get('FORGE_VRAM_RESERVE_GB', '1.2')) * 2**30)

        def free_vram():
            if os.environ.get('FORGE_VRAM_BUDGET_MB'):  # tests only
                return int(os.environ['FORGE_VRAM_BUDGET_MB']) * 2**20 + reserve
            torch.cuda.synchronize()
            free, total = torch.cuda.mem_get_info()
            # On Windows the driver reports free memory without counting other apps reliably, and
            # over-allocating silently spills into shared system memory (very slow). Never plan for more
            # than the card size minus 2 GB for Windows and other apps.
            cap = total - int(float(os.environ.get('FORGE_VRAM_OTHER_APPS_GB', '2.0')) * 2**30) - torch.cuda.memory_allocated()
            log(f'GPU memory: driver reports {free / 2**30:.1f} GB free of {total / 2**30:.1f} GB; planning with {min(free, cap) / 2**30:.1f} GB')
            return min(free, cap)

        def nbytes(m):
            return sum(t.numel() * t.element_size() for t in list(m.parameters()) + list(m.buffers()))

        def place_model():
            # Put as many blocks on the GPU as fit in the memory that is actually free (games and other
            # apps use VRAM too); the rest stay in RAM and are streamed in for each step. Overflowing
            # into Windows' shared GPU memory instead makes every step many times slower.
            conditioner.to('cpu')
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
            if next(model.parameters()).is_meta:
                model.load_state_dict(self.dit_sd, assign=True)
            t0 = time.time()
            for name, child in model.named_children():
                if child is not blocks:
                    child.to(cuda)
            for prm in model.parameters(recurse=False):
                prm.data = prm.data.to(cuda)
            budget = free_vram() - reserve
            streamed = []
            for b in blocks:
                size = nbytes(b)
                if size <= budget:
                    b.to(cuda)
                    budget -= size
                else:
                    b._forge_cpu = [(t, t.data) for t in list(b.parameters()) + list(b.buffers())]
                    streamed.append(b)
            state['streamed'] = streamed
            state['placed'] = True
            log(f'diffusion model placed in {time.time() - t0:.1f}s: {len(blocks) - len(streamed)} of {len(blocks)} blocks on the GPU, {len(streamed)} streamed from RAM')

        def stream_in(b, args, kwargs):
            if getattr(b, '_forge_cpu', None) is not None:
                for t, cpu in b._forge_cpu:
                    t.data = cpu.to(cuda, non_blocking=True)
            return None

        def stream_out(b, args, kwargs, out):
            if getattr(b, '_forge_cpu', None) is not None:
                for t, cpu in b._forge_cpu:
                    t.data = cpu
            return None

        for b in blocks:
            b.register_forward_pre_hook(stream_in, with_kwargs=True)
            b.register_forward_hook(stream_out, with_kwargs=True)

        def before_model(mod, args, kwargs):
            if not state['placed']:
                place_model()
            return to_cuda(args), to_cuda(kwargs)

        def drop_model():
            for b in state['streamed']:
                b._forge_cpu = None
            state['streamed'] = []
            if state['placed']:
                model.to('meta')  # drop the GPU copy; weights stay in the memory-mapped file
                state['placed'] = False
            if torch.cuda.is_available():
                torch.cuda.empty_cache()

        def before_vae(mod, args, kwargs):
            drop_model()
            mod.to(cuda)
            return to_cuda(args), to_cuda(kwargs)

        conditioner.register_forward_pre_hook(before_conditioner, with_kwargs=True)
        model.register_forward_pre_hook(before_model, with_kwargs=True)
        vae.register_forward_pre_hook(before_vae, with_kwargs=True)
        pipe.device = cuda
        self._release = lambda: (vae.to('cpu'), conditioner.to('cpu'), drop_model())

    def generate(self, image_bytes, p, send):
        import torch
        from PIL import Image
        from hy3dshape.pipelines import export_to_trimesh
        from hy3dshape.postprocessors import FloaterRemover, DegenerateFaceRemover, FaceReducer

        with self.lock:
            self.cancel.clear()
            t0 = time.time()
            log('generation started')
            image = Image.open(io.BytesIO(image_bytes))
            image.load()
            if p['remove_bg'] or image.mode == 'RGB':
                send({'type': 'stage', 'stage': 'background'})
                image = self.rembg(image.convert('RGB'))

            steps = p['steps']

            last = [time.time()]

            def on_step(i, _t, _out):
                if self.cancel.is_set():
                    raise Cancelled()
                now = time.time()
                log(f'step {i + 1}/{steps} {now - last[0]:.2f}s')
                last[0] = now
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
            white = io.BytesIO()
            mesh.export(white, file_type='glb')
            colored = None
            color_info = None
            if p['color']:
                send({'type': 'stage', 'stage': 'color'})
                from colorize import colorize, export_glb
                tc = time.time()
                cmesh, color_info = colorize(mesh.copy(), image)
                colored = export_glb(cmesh)
                log(f"colouring {time.time() - tc:.1f}s, matched view {color_info['view']} (IoU {color_info['iou']})")
            if getattr(self, '_release', None):
                self._release()
            log(f'generation finished in {time.time() - t0:.1f}s')
            rid = uuid.uuid4().hex
            self.results = {rid: colored if colored is not None else white.getvalue(), rid + '-white': white.getvalue()}  # latest only
            send({'type': 'done', 'id': rid, 'white_id': rid + '-white', 'colored': colored is not None,
                  'color_view': color_info, 'faces': int(mesh.faces.shape[0]),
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
                'color': q.get('color', '0') == '1',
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
                    waited = 0.0
                    while gen.state == 'loading':
                        time.sleep(0.5)
                        waited += 0.5
                        if waited % 5 == 0:
                            send({'type': 'heartbeat'})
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
    faulthandler.enable()  # native crashes print a traceback to stderr (generator.log)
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
