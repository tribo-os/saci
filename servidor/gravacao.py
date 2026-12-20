"""Grava o retângulo escolhido no quiosque e publica um pacote de vídeo no Workspace."""
from base64 import b64decode, b64encode
from binascii import Error as Base64Error
from contextlib import contextmanager
from io import BytesIO
from datetime import datetime
import json
import os
from pathlib import Path
import re
import select
import shutil
import sqlite3
import stat
import subprocess
from tempfile import TemporaryFile
from threading import Condition, Lock, Thread, Timer
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

router = APIRouter(prefix='/gravacao')
lock = Lock()
active = None
feeds = {}
last = {'state': 'idle'}


class Rectangle(BaseModel):
    x: int = Field(ge=0, le=16384)
    y: int = Field(ge=0, le=16384)
    width: int = Field(ge=32, le=16384)
    height: int = Field(ge=32, le=16384)


class Layer(BaseModel):
    id: str = Field(pattern='^[0-9a-f]{32}$')
    kind: str = Field(pattern='^(desktop|region|crop|window|frame|camera)$')
    source: str = Field(default='', max_length=160)
    region: Rectangle | None = None
    left: int = Field(default=0, ge=0, le=999)
    top: int = Field(default=0, ge=0, le=999)
    w: int = Field(default=1000, ge=20, le=1000)
    h: int = Field(default=1000, ge=20, le=1000)
    preview: bool = True


class Scene(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    source: str = Field(default='', max_length=160)
    kind: str = Field(default='window', pattern='^(window|desktop|region)$')
    region: Rectangle | None = None
    format: str = Field(default='source', pattern='^(source|landscape|portrait)$')
    volume: int = Field(default=100, ge=0, le=150)
    audio: str = Field(default='', max_length=30)
    camera: str = Field(default='', max_length=30)
    layers: list[Layer] | None = Field(default=None, max_length=8)
    position: str = Field(default='right', pattern='^(left|right)$')


class Capture(Scene, Rectangle):
    pass


class Composition(Scene):
    layers: list[Layer] = Field(min_length=1, max_length=8)


class Preview(Rectangle):
    format: str = Field(default='source', pattern='^(source|landscape|portrait)$')


def authorize(request):
    if request.headers.get('host') != '127.0.0.1:8000':
        raise HTTPException(403, 'A gravação está disponível na sessão gráfica local.')
    if request.method != 'GET' and request.headers.get('origin') != 'http://127.0.0.1:8000':
        raise HTTPException(403, 'Abra a gravação pelo desktop local.')


@contextmanager
def database():
    from servidor.arquivos import HOME
    path = HOME / '.local/share/tribo'
    path.mkdir(parents=True, mode=0o700, exist_ok=True)
    db = sqlite3.connect(path / 'gravacao.sqlite3')
    try:
        with db:
            db.execute('CREATE TABLE IF NOT EXISTS scenes (name TEXT PRIMARY KEY, data TEXT NOT NULL)')
            yield db
    finally:
        db.close()


def devices(pattern):
    return sorted(p.name for p in Path('/dev').iterdir()
                  if re.fullmatch(pattern, p.name) and os.access(p, os.R_OK))


def audio_inputs():
    try:
        status = Path('/dev/sndstat').read_text(errors='replace')
    except OSError:
        status = ''
    listed = []
    for line in status.splitlines():
        match = re.match(r'pcm(\d+): <(.+?)> .*?\((play/rec|rec)\)(.*)', line)
        if not match:
            continue
        unit, label, _, flags = match.groups()
        value = f'dsp{unit}'
        if os.access('/dev/' + value, os.R_OK):
            if 'default' in flags:
                label += ' · padrão'
            listed.append({'value': value, 'label': label})
    if listed:
        return listed
    return [{'value': name, 'label': 'Entrada padrão do sistema' if name == 'dsp'
             else 'Entrada de áudio ' + name.removeprefix('dsp')}
            for name in devices(r'dsp(?:[0-9]+(?:\.[0-9]+)?)?')]


def owner_authority(path):
    try:
        info = path.lstat()
    except OSError:
        return False
    return (stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid()
            and not info.st_mode & 0o077)


def xorg_session():
    """Use the authenticated worker's Xorg environment or its own live kiosk profile."""
    if os.geteuid() == 0:
        raise HTTPException(403, 'A gravação roda na conta da sessão gráfica.')
    xrandr = shutil.which('xrandr')
    if not xrandr:
        raise HTTPException(503, 'O xrandr é necessário para localizar a área de captura.')
    supplied = os.environ.get('XAUTHORITY')
    paths = [Path(supplied)] if supplied else []
    if not supplied:
        for directory in Path('/tmp').glob('tribo-xinit.*'):
            try:
                info = directory.lstat()
            except OSError:
                continue
            if stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid() and not info.st_mode & 0o077:
                paths.append(directory / '.Xauthority')
    display = os.environ.get('DISPLAY', ':0')
    if not re.fullmatch(r':[0-9]+(?:\.[0-9]+)?', display):
        raise HTTPException(503, 'A sessão Xorg local está indisponível.')
    paths = [path for path in paths if path.is_absolute() and owner_authority(path)]
    for authority in (*paths[:4], Path('/dev/null')):
        env = {**os.environ, 'DISPLAY': display, 'XAUTHORITY': str(authority), 'LC_ALL': 'C'}
        try:
            result = subprocess.run([xrandr, '--current'], env=env, capture_output=True,
                                    text=True, timeout=1.2, check=True)
        except (OSError, subprocess.SubprocessError):
            continue
        match = re.search(r'current (\d+) x (\d+)', result.stdout)
        if match:
            return env, (int(match[1]), int(match[2]))
    raise HTTPException(503, 'O serviço do Saci não conseguiu acessar a sessão Xorg local.')


def capture_status():
    if not shutil.which('ffmpeg'):
        return 'Instale o FFmpeg em Componentes da Loja.'
    try:
        xorg_session()
    except HTTPException as exc:
        return exc.detail
    return ''


@router.get('/config')
def config(request: Request):
    authorize(request)
    with database() as db:
        scenes = [json.loads(row[0]) for row in db.execute('SELECT data FROM scenes ORDER BY name')]
    reason = capture_status()
    return dict(scenes=scenes, audio=devices(r'dsp(?:[0-9]+(?:\.[0-9]+)?)?'),
                camera=devices(r'video[0-9]+'), audioInputs=audio_inputs(), ready=not reason, reason=reason,
                recorderApi=2)


@router.post('/cena')
def save_scene(request: Request, scene: Scene):
    authorize(request)
    with database() as db:
        db.execute('INSERT OR REPLACE INTO scenes VALUES (?, ?)', (scene.name, scene.model_dump_json()))
    return {'ok': True}


@router.post('/cena/remover')
def delete_scene(request: Request, scene: Scene):
    authorize(request)
    with database() as db:
        db.execute('DELETE FROM scenes WHERE name=?', (scene.name,))
    return {'ok': True}


def capture_input(rect, *, preview=False, session=None):
    executable = shutil.which('ffmpeg')
    if not executable:
        raise HTTPException(503, 'Instale o FFmpeg em Componentes da Loja.')
    env, (screen_width, screen_height) = session or xorg_session()
    width = min(rect.width, screen_width - rect.x) & ~1
    height = min(rect.height, screen_height - rect.y) & ~1
    if width < 32 or height < 32:
        raise HTTPException(422, 'O recorte está fora da área Xorg visível.')
    source = [executable, '-hide_banner', '-loglevel', 'error', '-nostats',
              '-filter_threads', '1', '-filter_complex_threads', '1',
              '-thread_queue_size', '8', '-f', 'x11grab', '-framerate', '5' if preview else '30',
              '-video_size', f'{width}x{height}', '-i', f"{env['DISPLAY']}+{rect.x},{rect.y}"]
    return source, env, width


def framing(format, resolution):
    long, short = resolution
    size = {'landscape': (long, short), 'portrait': (short, long)}.get(format)
    if not size:
        return None
    w, h = size
    return (f'scale={w}:{h}:force_original_aspect_ratio=decrease:force_divisible_by=2,'
            f'pad={w}:{h}:(ow-iw)/2:(oh-ih)/2')


@router.post('/previa')
def preview(request: Request, rect: Preview):
    authorize(request)
    source, env, _ = capture_input(rect, preview=True)
    resize = framing(rect.format, (720, 406)) or 'scale=720:720:force_original_aspect_ratio=decrease:force_divisible_by=2'
    try:
        result = subprocess.run(source + [
            '-map', '0:v', '-frames:v', '1', '-vf', resize,
            '-c:v', 'mjpeg', '-pix_fmt', 'yuvj420p', '-threads', '1', '-f', 'image2pipe', 'pipe:1',
        ], env=env, stdin=subprocess.DEVNULL, capture_output=True, timeout=4, check=True)
    except subprocess.CalledProcessError as exc:
        detail = exc.stderr.decode(errors='replace').strip().splitlines()
        raise HTTPException(503, detail[-1][:300] if detail else 'O FFmpeg não retornou a prévia.') from exc
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise HTTPException(503, 'A prévia do Xorg não respondeu.') from exc
    if not result.stdout:
        raise HTTPException(503, 'A fonte não retornou uma imagem.')
    return {'jpeg': b64encode(result.stdout).decode('ascii')}


def browser_input(fd):
    return ['-thread_queue_size', '8', '-probesize', '32', '-analyzeduration', '0',
            '-use_wallclock_as_timestamps', '1', '-f', 'image2pipe', '-framerate', '12',
            '-c:v', 'mjpeg', '-i', f'pipe:{fd}']


def audio_input(source):
    if not source:
        return []
    if source not in ({item['value'] for item in audio_inputs()}
                      | set(devices(r'dsp(?:[0-9]+(?:\.[0-9]+)?)?'))):
        raise HTTPException(422, 'Fonte de áudio indisponível.')
    return ['-thread_queue_size', '256', '-f', 'oss', '-i', '/dev/' + source]


ENCODER = ['-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
           '-movflags', '+frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4', 'pipe:1']


def screen_bounds(rectangles, size):
    screen_w, screen_h = size
    clipped = []
    for rect in rectangles:
        width = min(rect.width, screen_w - rect.x)
        height = min(rect.height, screen_h - rect.y)
        if width < 32 or height < 32:
            raise HTTPException(422, 'Uma fonte está fora da área Xorg visível.')
        clipped.append(Rectangle(x=rect.x, y=rect.y, width=width & ~1, height=height & ~1))
    left = min(rect.x for rect in clipped) & ~1
    top = min(rect.y for rect in clipped) & ~1
    right = min(screen_w & ~1, (max(rect.x + rect.width for rect in clipped) + 1) & ~1)
    bottom = min(screen_h & ~1, (max(rect.y + rect.height for rect in clipped) + 1) & ~1)
    return Rectangle(x=left, y=top, width=right-left, height=bottom-top), clipped


class PreviewSource(Rectangle):
    id: str = Field(pattern='^[0-9a-f]{32}$')


class PreviewBatch(BaseModel):
    sources: list[PreviewSource] = Field(min_length=1, max_length=8)


@router.post('/previas')
def preview_batch(request: Request, batch: PreviewBatch):
    """Read the Xorg viewport once, even when several screen regions are showing."""
    authorize(request)
    from PIL import Image
    session = xorg_session()
    bounds, rectangles = screen_bounds(batch.sources, session[1])
    command, env, _ = capture_input(bounds, preview=True, session=session)
    try:
        frame = subprocess.run(command + ['-frames:v', '1', '-c:v', 'png', '-threads', '1',
                                           '-f', 'image2pipe', 'pipe:1'], env=env,
                               stdin=subprocess.DEVNULL, capture_output=True, timeout=5, check=True)
        output = {}
        with Image.open(BytesIO(frame.stdout)) as screen:
            for source, rect in zip(batch.sources, rectangles, strict=True):
                x, y = rect.x - bounds.x, rect.y - bounds.y
                tile = screen.crop((x, y, x + rect.width, y + rect.height)).convert('RGB')
                tile.thumbnail((480, 480))
                image = BytesIO()
                tile.save(image, format='JPEG', quality=70)
                output[source.id] = b64encode(image.getvalue()).decode('ascii')
        return {'frames': output}
    except subprocess.CalledProcessError as exc:
        detail = exc.stderr.decode(errors='replace').strip().splitlines()
        raise HTTPException(503, detail[-1][:300] if detail else 'O FFmpeg não retornou a prévia.') from exc
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise HTTPException(503, 'A prévia do Xorg não respondeu.') from exc


def composition_command(scene, readers):
    executable = shutil.which('ffmpeg')
    if not executable:
        raise HTTPException(503, 'Instale o FFmpeg em Componentes da Loja.')
    screen_layers = [layer for layer in scene.layers if layer.kind in {'desktop', 'region', 'crop'}]
    session = xorg_session() if screen_layers else None
    env = session[0] if session else os.environ.copy()
    width, height = (1080, 1920) if scene.format == 'portrait' else (1920, 1080)
    cmd = [executable, '-hide_banner', '-loglevel', 'error', '-nostats',
           '-filter_threads', '1', '-filter_complex_threads', '1',
           '-re', '-f', 'lavfi', '-i', f'color=black:size={width}x{height}:rate=30']
    filters = ['[0:v]setpts=PTS-STARTPTS[base0]']
    source_map = {}
    inputs = 1
    if screen_layers:
        if any(layer.region is None for layer in screen_layers):
            raise HTTPException(422, 'Uma área da cena não foi selecionada.')
        bounds, rectangles = screen_bounds([layer.region for layer in screen_layers], session[1])
        screen, _, _ = capture_input(bounds, session=session)
        cmd += screen[screen.index('-thread_queue_size'):]
        inputs += 1
        if len(screen_layers) > 1:
            names = ''.join(f'[screen{index}]' for index in range(len(screen_layers)))
            filters.append(f'[1:v]split={len(screen_layers)}{names}')
        for index, (layer, rect) in enumerate(zip(screen_layers, rectangles, strict=True)):
            source = '[1:v]' if len(screen_layers) == 1 else f'[screen{index}]'
            source_map[layer.id] = (source, f'crop={rect.width}:{rect.height}:{rect.x-bounds.x}:{rect.y-bounds.y},')
    for index, layer in enumerate(scene.layers, 1):
        left = min(layer.left, 1000 - layer.w) * width // 1000
        top = min(layer.top, 1000 - layer.h) * height // 1000
        w = (layer.w * width // 1000) & ~1
        h = (layer.h * height // 1000) & ~1
        if layer.id in source_map:
            video, crop = source_map[layer.id]
        else:
            video, crop = f'[{inputs}:v]', ''
            inputs += 1
            if layer.id in readers:
                cmd += browser_input(readers[layer.id])
            elif layer.kind == 'camera' and layer.source in devices(r'video[0-9]+'):
                cmd += ['-thread_queue_size', '8', '-f', 'v4l2', '-i', '/dev/' + layer.source]
            else:
                raise HTTPException(422, 'Uma fonte da cena não está conectada.')
        filters.append(f'{video}{crop}setpts=PTS-STARTPTS,scale={w}:{h}:force_original_aspect_ratio=decrease:'
                       f'force_divisible_by=2,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1[layer{index}]')
        filters.append(f'[base{index - 1}][layer{index}]overlay={left}:{top}:eof_action=pass[base{index}]')
    cmd += audio_input(scene.audio)
    cmd += ['-filter_complex', ';'.join(filters), '-map', f'[base{len(scene.layers)}]']
    if scene.audio:
        cmd += ['-map', f'{inputs}:a', '-af', f'volume={scene.volume / 100}', '-c:a', 'aac']
    return cmd + ENCODER, env


def command(capture, camera_fd=None):
    cmd, env, width = capture_input(capture)
    if capture.camera and camera_fd is None and capture.camera not in devices(r'video[0-9]+'):
        raise HTTPException(422, 'Câmera indisponível.')
    if camera_fd is not None:
        cmd += browser_input(camera_fd)
    elif capture.camera:
        cmd += ['-thread_queue_size', '8', '-f', 'v4l2', '-i', '/dev/' + capture.camera]
    cmd += audio_input(capture.audio)
    filters = []
    video = '[0:v]'
    if capture.camera:
        edge = '12' if capture.position == 'left' else 'max(0,W-w-12)'
        filters.append(f'[1:v]scale={max(16, (width // 4) & ~1)}:-2[cam]')
        filters.append(f'{video}[cam]overlay={edge}:max(0,H-h-12)[composed]')
        video = '[composed]'
    resize = framing(capture.format, (1920, 1080))
    if resize:
        filters.append(f'{video}{resize}[formatted]')
        video = '[formatted]'
    if filters:
        cmd += ['-filter_complex', ';'.join(filters), '-map', video]
    else:
        cmd += ['-map', '0:v']
    if capture.audio:
        cmd += ['-map', f'{2 if capture.camera else 1}:a', '-af', f'volume={capture.volume / 100}',
                '-c:a', 'aac']
    return cmd + ENCODER, env


@contextmanager
def tutorial_folder():
    from servidor.arquivos import directory
    with directory(['Videos']) as root:
        try:
            os.mkdir('Tutoriais', 0o700, dir_fd=root)
        except FileExistsError:
            pass
        with directory(['Videos', 'Tutoriais']) as folder:
            yield folder


def record(process, log, folder, stage, title, scene):
    global active, last
    from servidor.miniaturas import render
    from servidor.pacotes import atomic
    path = f'Videos/Tutoriais/{title}'
    result = {}
    stage_fd = None
    try:
        stage_fd = os.open(stage, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=folder)
        video = os.open('gravacao.mp4', os.O_RDWR | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=stage_fd)
        with os.fdopen(video, 'w+b') as target, process.stdout:
            shutil.copyfileobj(process.stdout, target, length=256 * 1024)
            target.flush()
            status = process.wait()
            if status or target.tell() == 0:
                log.seek(max(0, log.seek(0, os.SEEK_END) - 2048))
                raise RuntimeError(log.read().decode(errors='replace').strip() or 'FFmpeg encerrou sem gerar vídeo.')
            meta = dict(title=title, file='gravacao.mp4', scene=scene.name, source=scene.source,
                        size=target.tell(), mime='video/mp4')
            if scene.layers:
                meta['layers'] = [layer.model_dump() for layer in scene.layers]
            target.seek(0)
            try:
                cover = render(target, '.mp4')
                if cover:
                    atomic(stage_fd, 'capa.jpg', cover)
                    meta['cover'] = 'capa.jpg'
            except (ValueError, OSError, subprocess.SubprocessError):
                pass
            atomic(stage_fd, 'video.json', json.dumps(meta, ensure_ascii=False, indent=2).encode())
        os.rename(stage, title, src_dir_fd=folder, dst_dir_fd=folder)
        result = {'state': 'saved', 'path': f'{path}/gravacao.mp4'}
    except (RuntimeError, OSError, subprocess.SubprocessError) as exc:
        if process.poll() is None:
            process.terminate()
            process.wait()
        # Keep bytes in the private staging folder if writing or finalization failed.
        result = {'state': 'error', 'detail': str(exc), 'recovery': f'Videos/Tutoriais/{stage}'}
    finally:
        log.close()
        if stage_fd is not None:
            os.close(stage_fd)
        os.close(folder)
        with lock:
            close_feeds()
            active, last = None, result or {'state': 'error', 'detail': 'Falha ao finalizar a gravação.'}


class BrowserFeed:
    def __init__(self, writer):
        self.writer = writer
        self.condition = Condition()
        self.frame = None
        self.closed = False
        os.set_blocking(writer, False)

    def close(self):
        with self.condition:
            self.closed = True
            self.condition.notify()

    def enqueue(self, frame):
        with self.condition:
            if self.closed:
                raise HTTPException(409, 'A fonte de vídeo foi encerrada.')
            self.frame = frame
            self.condition.notify()

    def pump(self):
        try:
            while True:
                with self.condition:
                    self.condition.wait_for(lambda: self.closed or self.frame is not None)
                    if self.closed:
                        return
                    frame, self.frame = memoryview(self.frame), None
                while frame and not self.closed:
                    if select.select([], [self.writer], [], .2)[1]:
                        try:
                            frame = frame[os.write(self.writer, frame):]
                        except BlockingIOError:
                            continue
        except OSError:
            self.close()
        finally:
            os.close(self.writer)


def close_feeds():
    for feed in feeds.values():
        feed.close()
    feeds.clear()


class CameraFrame(BaseModel):
    jpeg: str = Field(min_length=4, max_length=400000)
    layer: str = Field(default='legacy', pattern='^(legacy|[0-9a-f]{32})$')


@router.post('/camera')
def feed_camera(request: Request, frame: CameraFrame):
    authorize(request)
    try:
        data = b64decode(frame.jpeg, validate=True)
    except (Base64Error, ValueError) as exc:
        raise HTTPException(422, 'Quadro da fonte inválido.') from exc
    if not data.startswith(b'\xff\xd8') or not data.endswith(b'\xff\xd9'):
        raise HTTPException(422, 'Quadro da fonte inválido.')
    with lock:
        feed = feeds.get(frame.layer)
        if not feed or active is None or last['state'] != 'recording':
            raise HTTPException(409, 'A gravação da fonte foi encerrada.')
        feed.enqueue(data)
    return {'ok': True}


@router.post('/iniciar')
def start(request: Request, capture: Capture | Composition):
    global active, last
    authorize(request)
    with lock:
        if active is not None:
            raise HTTPException(409, 'Já há uma gravação em andamento.')
        token = uuid4().hex[:10]
        name = re.sub(r'[/\\\x00-\x1f]', '-', capture.name).strip(' .') or 'Gravação'
        name = name.encode()[:120].decode(errors='ignore')
        title = name + datetime.now().strftime(' %Y-%m-%d %H-%M-%S ') + token
        stage = '.gravacao-' + token
        with tutorial_folder() as folder:
            group = isinstance(capture, Composition)
            if group and len({layer.id for layer in capture.layers}) != len(capture.layers):
                raise HTTPException(422, 'Cada fonte da cena precisa de uma identidade única.')
            keys = ([layer.id for layer in capture.layers if layer.kind in {'window', 'frame'}
                     or (layer.kind == 'camera' and layer.source == 'browser')]
                    if group else ['legacy'] if capture.camera == 'browser' else [])
            pipes = {}
            log = None
            stage_created = False
            try:
                for key in keys:
                    pipes[key] = os.pipe()
                readers = {key: pair[0] for key, pair in pipes.items()}
                cmd, env = (composition_command(capture, readers) if group
                            else command(capture, readers.get('legacy')))
                log = TemporaryFile()
                os.mkdir(stage, 0o700, dir_fd=folder)
                stage_created = True
                process = subprocess.Popen(cmd, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                           stderr=log, pass_fds=tuple(readers.values()))
            except (OSError, HTTPException) as exc:
                for _, writer in pipes.values():
                    os.close(writer)
                if log is not None:
                    log.close()
                if stage_created:
                    os.rmdir(stage, dir_fd=folder)
                if isinstance(exc, HTTPException):
                    raise
                raise HTTPException(503, 'Não foi possível iniciar o FFmpeg.') from exc
            finally:
                for reader, _ in pipes.values():
                    os.close(reader)
            for key, (_, writer) in pipes.items():
                feed = BrowserFeed(writer)
                feeds[key] = feed
                Thread(target=feed.pump, daemon=True).start()
            active, last = process, {'state': 'recording'}
            Thread(target=record, args=(process, log, os.dup(folder), stage, title, capture), daemon=True).start()
        return last


@router.get('/estado')
def status(request: Request):
    authorize(request)
    with lock:
        return last


def force_stop(process):
    if process.poll() is None:
        process.kill()


@router.post('/parar')
def stop(request: Request):
    global last
    authorize(request)
    with lock:
        if active and last['state'] == 'recording':
            last = {'state': 'finishing'}
            close_feeds()
            try:
                with active.stdin as control:
                    control.write(b'q\n')
            except BrokenPipeError:
                pass
            timeout = Timer(12, force_stop, args=(active,))
            timeout.daemon = True
            timeout.start()
        return last
