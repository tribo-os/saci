"""Grava o retângulo escolhido no quiosque e publica um pacote de vídeo no Workspace."""
from base64 import b64encode
from contextlib import contextmanager
from datetime import datetime
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import stat
import subprocess
from tempfile import TemporaryFile
from threading import Lock, Thread, Timer
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

router = APIRouter(prefix='/gravacao')
lock = Lock()
active = None
last = {'state': 'idle'}


class Rectangle(BaseModel):
    x: int = Field(ge=0, le=16384)
    y: int = Field(ge=0, le=16384)
    width: int = Field(ge=32, le=16384)
    height: int = Field(ge=32, le=16384)


class Scene(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    source: str = Field(default='', max_length=160)
    kind: str = Field(default='window', pattern='^(window|desktop|region)$')
    region: Rectangle | None = None
    format: str = Field(default='source', pattern='^(source|landscape|portrait)$')
    volume: int = Field(default=100, ge=0, le=150)
    audio: str = Field(default='', max_length=30)
    camera: str = Field(default='', max_length=30)
    position: str = Field(default='right', pattern='^(left|right)$')


class Capture(Scene, Rectangle):
    pass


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
                camera=devices(r'video[0-9]+'), ready=not reason, reason=reason)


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


def capture_input(rect):
    executable = shutil.which('ffmpeg')
    if not executable:
        raise HTTPException(503, 'Instale o FFmpeg em Componentes da Loja.')
    env, (screen_width, screen_height) = xorg_session()
    width = min(rect.width, screen_width - rect.x) & ~1
    height = min(rect.height, screen_height - rect.y) & ~1
    if width < 32 or height < 32:
        raise HTTPException(422, 'O recorte está fora da área Xorg visível.')
    source = [executable, '-hide_banner', '-loglevel', 'warning', '-nostats',
              '-thread_queue_size', '64', '-f', 'x11grab', '-framerate', '30',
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
    source, env, _ = capture_input(rect)
    resize = framing(rect.format, (720, 406)) or 'scale=720:720:force_original_aspect_ratio=decrease'
    try:
        result = subprocess.run(source + [
            '-map', '0:v', '-frames:v', '1', '-vf', resize,
            '-c:v', 'mjpeg', '-threads', '1', '-f', 'image2pipe', 'pipe:1',
        ], env=env, stdin=subprocess.DEVNULL, capture_output=True, timeout=4, check=True)
    except (OSError, subprocess.SubprocessError) as exc:
        raise HTTPException(503, 'Não foi possível atualizar a prévia da fonte.') from exc
    if not result.stdout:
        raise HTTPException(503, 'A fonte não retornou uma imagem.')
    return {'jpeg': b64encode(result.stdout).decode('ascii')}


def command(capture):
    cmd, env, width = capture_input(capture)
    if capture.audio and capture.audio not in devices(r'dsp(?:[0-9]+(?:\.[0-9]+)?)?'):
        raise HTTPException(422, 'Fonte de áudio indisponível.')
    if capture.camera and capture.camera not in devices(r'video[0-9]+'):
        raise HTTPException(422, 'Câmera indisponível.')
    if capture.camera:
        cmd += ['-thread_queue_size', '64', '-f', 'v4l2', '-i', '/dev/' + capture.camera]
    if capture.audio:
        cmd += ['-thread_queue_size', '256', '-f', 'oss', '-i', '/dev/' + capture.audio]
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
    cmd += ['-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
            '-movflags', '+frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4', 'pipe:1']
    return cmd, env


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
            active, last = None, result or {'state': 'error', 'detail': 'Falha ao finalizar a gravação.'}


@router.post('/iniciar')
def start(request: Request, capture: Capture):
    global active, last
    authorize(request)
    with lock:
        if active is not None:
            raise HTTPException(409, 'Já há uma gravação em andamento.')
        cmd, env = command(capture)
        token = uuid4().hex[:10]
        name = re.sub(r'[/\\\x00-\x1f]', '-', capture.name).strip(' .') or 'Gravação'
        name = name.encode()[:120].decode(errors='ignore')
        title = name + datetime.now().strftime(' %Y-%m-%d %H-%M-%S ') + token
        stage = '.gravacao-' + token
        with tutorial_folder() as folder:
            log = TemporaryFile()
            os.mkdir(stage, 0o700, dir_fd=folder)
            try:
                process = subprocess.Popen(cmd, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=log)
            except OSError as exc:
                log.close()
                os.rmdir(stage, dir_fd=folder)
                raise HTTPException(503, 'Não foi possível iniciar o FFmpeg.') from exc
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
            try:
                with active.stdin as control:
                    control.write(b'q\n')
            except BrokenPipeError:
                pass
            timeout = Timer(12, force_stop, args=(active,))
            timeout.daemon = True
            timeout.start()
        return last
