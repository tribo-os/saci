"""Read directory metadata inside the Pajé workspace."""
from contextlib import contextmanager
from datetime import datetime, timezone
import os
import pwd
import shutil
import stat
import re
import subprocess
import base64
from pathlib import Path
import errno
import json
import uuid
from contextlib import ExitStack
from typing import Literal
from pydantic import BaseModel, Field

from fastapi import APIRouter, HTTPException

router = APIRouter()
from servidor import associacoes, busca, desktop_dock, gravacao, gutenberg, leitor, remotos
router.include_router(remotos.router)
router.include_router(associacoes.router)
router.include_router(desktop_dock.router)
router.include_router(leitor.router)
router.include_router(gravacao.router)
ACCOUNT = pwd.getpwuid(os.geteuid())
HOME = Path(ACCOUNT.pw_dir)
CANONICAL_WORKSPACE = (HOME.parent if HOME.name == 'system' else HOME) / 'Workspace'
LEGACY_WORKSPACE = HOME / 'pajeWorkspace'
WORKSPACE = str(LEGACY_WORKSPACE if not os.path.lexists(CANONICAL_WORKSPACE) and LEGACY_WORKSPACE.is_dir()
                else CANONICAL_WORKSPACE)
from servidor.biblioteca import music_router
router.include_router(music_router(WORKSPACE, Path(ACCOUNT.pw_dir)/".cache/paje"))
FOLDERS = ('Desktop', 'Documents', 'Downloads', 'Music', 'Pictures', 'Projects', 'Videos', 'Books', 'Models3D')
DIRECTORY = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW

def volumes():
    """Mounted user data volumes. System and pseudo filesystems are excluded."""
    if not Path('/sbin/mount').exists():
        return []
    try:
        data = subprocess.check_output(['/sbin/mount','-p'], text=True, timeout=3)
    except (OSError, subprocess.SubprocessError):
        return []
    result=[]
    for line in data.splitlines():
        fields=line.split()
        if len(fields)<3:
            continue
        device, target, fs=fields[:3]
        target=re.sub(r'\\([0-7]{3})', lambda m:chr(int(m[1],8)),target)
        mtp=bool(re.fullmatch(r'/media/tribo/mtp[1-9][0-9]{0,2}',target) and fs.startswith('fusefs'))
        if (not device.startswith('/dev/') and not mtp) or not target.startswith(('/media/','/mnt/')) or target.startswith('/mnt/saci-apps'):
            continue
        if not os.path.isdir(target):
            continue
        name=Path(target).name
        if mtp:fs='mtp'
        if re.fullmatch(r'[a-zA-Z0-9_.-]+',name):
            result.append(dict(name=name,path='@volumes/'+name,mount=target,device=device,filesystem=fs))
    return result

@router.get('/volumes')
def list_volumes():
    return volumes()

def browse_root(names):
    if names and names[0]=='@system':
        return os.open('/', DIRECTORY),names[1:]
    if names and names[0]=='@volumes':
        if len(names)<2:
            raise HTTPException(400,'Selecione um volume.')
        volume=next((v for v in volumes() if v['name']==names[1]),None)
        if not volume:
            raise HTTPException(404,'Volume indisponível.')
        return os.open(volume['mount'],DIRECTORY),names[2:]
    return open_workspace(),names


def parts(path):
    if not path:
        return []
    names = path.split('/')
    if names[0] == '.saci-lixeira':
        raise HTTPException(403, 'Área reservada à lixeira.')
    if any(n in ('', '.', '..') or '\x00' in n for n in names):
        raise HTTPException(400, 'Caminho fora do Workspace.')
    return names

def open_workspace():
    try:
        return os.open(WORKSPACE, DIRECTORY)
    except FileNotFoundError:
        try:
            os.mkdir(WORKSPACE, 0o700)
        except FileExistsError:
            pass
        fd = os.open(WORKSPACE, DIRECTORY)
        try:
            for name in FOLDERS:
                try:
                    os.mkdir(name, 0o700, dir_fd=fd)
                except FileExistsError:
                    pass
        except BaseException:
            os.close(fd)
            raise
        return fd


@contextmanager
def directory(names):
    try:
        fd, names = browse_root(names)
    except OSError as exc:
        raise HTTPException(503, 'Workspace indisponível para a conta ' + ACCOUNT.pw_name) from exc
    try:
        for name in names:
            child = os.open(name, DIRECTORY, dir_fd=fd)
            os.close(fd)
            fd = child
        yield fd
    except FileExistsError:
        raise HTTPException(409, 'Já existe um item com esse nome.')
    except PermissionError:
        raise HTTPException(403, 'Sem permissão para ler esta pasta.')
    except (NotADirectoryError, FileNotFoundError):
        raise HTTPException(404, 'Pasta indisponível.')
    except OSError as exc:
        raise HTTPException(409 if exc.errno in (errno.ELOOP,errno.ENOTEMPTY) else 400, exc.strerror) from exc
    finally:
        os.close(fd)

router.include_router(gutenberg.router_for(directory))


# Contract consumed by ProjectTypes.js and the details panel.
PROJECT_MARKERS = frozenset("""
package.json node_modules deno.json bun.lockb pyproject.toml requirements.txt
main.py manage.py .venv venv Pipfile Cargo.toml go.mod pom.xml build.gradle
Gemfile composer.json Dockerfile docker-compose.yml Makefile CMakeLists.txt
index.html .git .env
""".split())


def folder_summary(parent_fd, name):
    try:
        fd = os.dup(parent_fd) if name is None else os.open(name, DIRECTORY, dir_fd=parent_fd)
        try:
            with os.scandir(fd) as children:
                found = []
                count = 0
                for child in children:
                    count += 1
                    if child.name in PROJECT_MARKERS:
                        found.append(child.name)
                    if count > 2048:
                        # Bound work per sibling even for large media or package directories.
                        found = []
                        for marker in PROJECT_MARKERS:
                            try:
                                os.stat(marker, dir_fd=fd, follow_symlinks=False)
                                found.append(marker)
                            except FileNotFoundError:
                                pass
                        return None, sorted(found)
                return count, sorted(found)
        finally:
            os.close(fd)
    except (PermissionError, FileNotFoundError, NotADirectoryError):
        return None, []


MEDIA_CACHE = Path(ACCOUNT.pw_dir)/'.cache/paje/saci-media'
MEDIA_MIME = {'.mp3':'audio/mpeg','.ogg':'audio/ogg','.opus':'audio/ogg','.flac':'audio/flac',
              '.wav':'audio/wav','.m4a':'audio/mp4','.aac':'audio/aac','.mp4':'video/mp4',
              '.webm':'video/webm','.mov':'video/quicktime','.webp':'image/webp','.bmp':'image/bmp',
              '.avif':'image/avif','.jpg':'image/jpeg','.jpeg':'image/jpeg','.png':'image/png','.gif':'image/gif'}


def media_cache(info):
    return MEDIA_CACHE/f'{info.st_dev}-{info.st_ino}-{info.st_size}-{info.st_mtime_ns}'


def player_path(mime):
    ident = {'video':'boitata','audio':'uirapuru'}.get(mime.split('/')[0])
    if ident:
        registry = Path('/var/db/saci-webapps')
        if (registry/(ident+'.link')).is_file():
            return '/live/app/'+ident+'/index.html'
        if (registry/ident/'index.html').is_file():
            return '/app/'+ident+'/index.html'
    return None


def inline_media(data, mime):
    return 'data:'+mime+';base64,'+base64.b64encode(data).decode('ascii')


TAG_FILE=Path(ACCOUNT.pw_dir)/'.config'/'paje'/'saci-tags.json'
TAG_LOCK=__import__('threading').RLock()
TAG_CACHE=None
MODEL_FORMATS={'gltf','glb','fbx','obj','stl','blend','dae','3ds','ply','usd','usda','usdc','usdz','abc','step','stp','iges','igs','3mf','vrm'}

def tag_data():
    global TAG_CACHE
    if TAG_CACHE is None:
        try:TAG_CACHE=json.loads(TAG_FILE.read_text())
        except (OSError,ValueError):TAG_CACHE={}
    return TAG_CACHE

def tag_key(path,info):
    if path.startswith('@remote/'):return 'remote:'+path
    if not info or not stat.S_ISREG(info.st_mode):return None
    return f'local:{info.st_dev}:{info.st_ino}'

def tags_for(path,info,name):
    if not path or (info is not None and not stat.S_ISREG(info.st_mode)):return []
    ext=Path(name).suffix.lower().lstrip('.')
    auto=[ext.upper()] if ext in MODEL_FORMATS else []
    key=tag_key(path,info)
    with TAG_LOCK:
        custom=tag_data().get(key,[]) if key else []
    return list(dict.fromkeys(auto+custom))

class TagChange(BaseModel):
    path: str
    tags: list[str]

@router.post('/tags')
def change_tags(change: TagChange):
    values=[]
    if len(change.tags)>32:raise HTTPException(400,'Máximo de 32 tags.')
    for value in change.tags:
        value=value.strip()
        if not value or len(value)>64 or any(ord(c)<32 for c in value):raise HTTPException(400,'Tag inválida.')
        if value not in values:values.append(value)
    path=change.path
    if path.startswith('@remote/'):
        row=remotos.item(path)
        if row.get('type')!='file':raise HTTPException(400,'Selecione um arquivo.')
        key=tag_key(path,None)
        info=None;name=row['name']
    else:
        names=normal_path(path)
        if not names or any(n.startswith('.') for n in names):raise HTTPException(403,'Arquivo protegido.')
        with directory(names[:-1]) as fd:
            info=os.stat(names[-1],dir_fd=fd,follow_symlinks=False)
        if not stat.S_ISREG(info.st_mode):raise HTTPException(400,'Selecione um arquivo.')
        key=tag_key(path,info);name=names[-1]
    with TAG_LOCK:
        data=tag_data();data[key]=values
        TAG_FILE.parent.mkdir(parents=True,exist_ok=True,mode=0o700)
        import tempfile
        with tempfile.NamedTemporaryFile('w',dir=TAG_FILE.parent,delete=False) as f:
            json.dump(data,f,ensure_ascii=False);temp=f.name
        os.chmod(temp,0o600);os.replace(temp,TAG_FILE)
    return {'tags':tags_for(path,info,name)}

def project_info(parent_fd, name):
    """Lê só o descritor pequeno da pasta, sem seguir links de um clone."""
    default = {'name':name, 'icon':'◆'}
    try:
        folder = os.open(name, DIRECTORY, dir_fd=parent_fd)
        try:
            fd=os.open('projeto.tribo.json', os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK, dir_fd=folder)
        finally:
            os.close(folder)
        with os.fdopen(fd,'rb') as source:
            info=os.fstat(source.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_size>2048:
                return default
            data=json.loads(source.read(2049))
        if not isinstance(data,dict):
            return default
        label=data.get('name')
        if isinstance(label,str) and 0<len(label.strip())<=64 and label.isprintable():
            default['name']=label.strip()
        if data.get('icon') in list('◆◉▣⬡✦▲🧩🚀🎵🌐📚🎮🤖🔧'):
            default['icon']=data['icon']
    except (OSError, ValueError,RecursionError):
        pass
    return default


def entry(name, path, info, parent_fd):
    count, markers = folder_summary(parent_fd, name if path else None) if stat.S_ISDIR(info.st_mode) else (0, [])
    thumbnail = ''
    if stat.S_ISREG(info.st_mode):
        try:
            with (media_cache(info)/'poster.jpg').open('rb') as poster:
                small = poster.read(16385)
            if len(small) <= 16384:
                thumbnail = inline_media(small, 'image/jpeg')
        except FileNotFoundError:
            pass
    project = project_info(parent_fd,name) if path.rpartition('/')[0]=='Projects' and stat.S_ISDIR(info.st_mode) else None
    return dict(name=name, path=path, parent=path.rpartition('/')[0], project=project,
                type='dir' if stat.S_ISDIR(info.st_mode) else 'file',
                size=info.st_size, childCount=count, markers=markers, hidden=name.startswith('.'),
                mtime=datetime.fromtimestamp(info.st_mtime,timezone.utc).isoformat(),
                permissions=stat.filemode(info.st_mode), owner=str(info.st_uid),
                starred=False, content='', src=thumbnail,tags=tags_for(path,info,name))

@router.get('/home')
def home():
    with directory([]) as fd:
        for folder in ('Books','Models3D'):
            try:os.mkdir(folder,0o700,dir_fd=fd)
            except FileExistsError:pass
        total, used, free = shutil.disk_usage(fd)
    return dict(path='/',user=ACCOUNT.pw_name,total=total,used=used,free=free,
                percent=round(100*used/total) if total else 0)

@router.get('/pastas')
def list_folder(path: str = ''):
    if path=='@remote' or path.startswith('@remote/'):
        return [dict(row,tags=tags_for(row.get('path',''),None,row.get('name',''))) for row in remotos.folder(path)]
    if path == '.Trash':
        return trash_entries()
    if path=='@volumes':
        return [dict(name=v['name'],path=v['path'],type='dir',hidden=False,size=0,mtime='',starred=False) for v in volumes()]
    with directory(parts(path)) as fd:
        result = []
        with os.scandir(fd) as children:
            for child in children:
                if child.name.startswith('.'):
                    continue
                try:
                    info = child.stat(follow_symlinks=False)
                except FileNotFoundError:
                    continue
                result.append(entry(child.name, '/'.join(filter(None,(path,child.name))), info, fd))
        return result

@router.get('/item')
def item(path: str = ''):
    if path=='@remote' or path.startswith('@remote/'):
        row=remotos.item(path)
        return dict(row,tags=tags_for(path,None,row.get('name','')))
    names = parts(path)
    if names and (names==['@system'] or len(names)==2 and names[0]=='@volumes'):
        with directory(names) as fd:
            return entry(names[-1],path,os.fstat(fd),fd)
    with directory(names[:-1]) as fd:
        if not names:
            return entry('Início','',os.fstat(fd),fd)
        return entry(names[-1],path,os.stat(names[-1],dir_fd=fd,follow_symlinks=False),fd)


class Operation(BaseModel):
    action: Literal['mkdir','create','rename','move','copy','trash','restore','remove','empty']
    path: str = ''
    name: str = ''
    destination: str = ''
    content: str = ''


def normal_path(path):
    names = parts(path)
    if names and names[0] in ('@system','@volumes','@remote'):
        raise HTTPException(403,'Volume de sistema ou externo em modo somente leitura.')
    if names and names[0] == '.Trash':
        raise HTTPException(400,'Use as ações da lixeira.')
    return names


def filename(name):
    if len(normal_path(name)) != 1:
        raise HTTPException(400,'Nome inválido.')
    return name


def vacant(fd,name):
    try:
        os.stat(name,dir_fd=fd,follow_symlinks=False)
    except FileNotFoundError:
        return
    raise HTTPException(409,'Já existe um item com esse nome.')


def erase(fd,name):
    if stat.S_ISDIR(os.stat(name,dir_fd=fd,follow_symlinks=False).st_mode):
        shutil.rmtree(name,dir_fd=fd)
    else:
        os.unlink(name,dir_fd=fd)


def copy_item(src,name,dst,target):
    info=os.stat(name,dir_fd=src,follow_symlinks=False)
    if stat.S_ISDIR(info.st_mode):
        os.mkdir(target,0o700,dir_fd=dst)
        try:
            with ExitStack() as stack:
                a=os.open(name,DIRECTORY,dir_fd=src)
                stack.callback(os.close,a)
                b=os.open(target,DIRECTORY,dir_fd=dst)
                stack.callback(os.close,b)
                for child in os.listdir(a):
                    copy_item(a,child,b,child)
        except Exception:
            erase(dst,target)
            raise
    elif stat.S_ISREG(info.st_mode):
        a=os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=src)
        with os.fdopen(a,'rb') as inp:
            if not stat.S_ISREG(os.fstat(a).st_mode):
                raise HTTPException(400,'Tipo de arquivo incompatível.')
            b=os.open(target,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600,dir_fd=dst)
            try:
                with os.fdopen(b,'wb') as out:
                    shutil.copyfileobj(inp,out)
                    out.flush();os.fsync(out.fileno())
            except Exception:
                os.unlink(target,dir_fd=dst)
                raise
    else:
        raise HTTPException(400,'A cópia aceita pastas e arquivos regulares.')


def move_item(src,name,dst,target):
    """A rename within a dataset, or a durable copy before source removal."""
    try:os.rename(name,target,src_dir_fd=src,dst_dir_fd=dst);return
    except OSError as exc:
        if exc.errno!=errno.EXDEV:raise
    # Hold the original in its own dataset while copying. On copy failure,
    # restore the original name; a verified destination is never rolled back
    # after source cleanup starts.
    holding='.saci-move-'+uuid.uuid4().hex
    os.rename(name,holding,src_dir_fd=src,dst_dir_fd=src)
    try:copy_item(src,holding,dst,target)
    except Exception:
        vacant(src,name);os.rename(holding,name,src_dir_fd=src,dst_dir_fd=src)
        raise
    try:erase(src,holding)
    except Exception:
        try:vacant(src,name);os.rename(holding,name,src_dir_fd=src,dst_dir_fd=src)
        except Exception:pass
        raise HTTPException(409,'Cópia concluída, mas a origem não pôde ser removida completamente. O destino foi preservado.')

BIN = '.saci-lixeira'

def trash_entries():
    try:
        with directory([BIN]) as fd:
            ids=os.listdir(fd)
    except HTTPException as exc:
        if exc.status_code==404:
            return []
        raise
    result=[]
    for key in ids:
        if len(key)!=32 or any(c not in '0123456789abcdef' for c in key):
            continue
        with directory([BIN,key]) as slot:
            try:
                source=origin(slot)
                info=os.stat('item',dir_fd=slot,follow_symlinks=False)
            except FileNotFoundError:
                continue
            row=entry('item','.Trash/'+key,info,slot)
            row.update(name=source.rsplit('/',1)[-1],trashedFrom=source.rpartition('/')[0])
            result.append(row)
    return result


def origin(slot):
    with os.fdopen(os.open('origem.json',os.O_RDONLY|os.O_NOFOLLOW,dir_fd=slot)) as file:
        return json.load(file)


def trash_action(path,restore):
    names=parts(path)
    if len(names)!=2 or names[0]!='.Trash' or len(names[1])!=32 or any(c not in '0123456789abcdef' for c in names[1]):
        raise HTTPException(400,'Entrada da lixeira inválida.')
    key=names[1]
    with directory([BIN,key]) as slot:
        if restore:
            source=normal_path(origin(slot))
            with directory(source[:-1]) as dst:
                vacant(dst,source[-1])
                move_item(slot,'item',dst,source[-1])
        else:
            erase(slot,'item')
        os.unlink('origem.json',dir_fd=slot)
    with directory([BIN]) as fd:
        os.rmdir(key,dir_fd=fd)


@router.post('/operacoes')
def operate(op:Operation):
    if op.action=='empty':
        for row in trash_entries():
            trash_action(row['path'],False)
        return {'ok':True}
    if op.action=='restore' or (op.action=='remove' and op.path.startswith('.Trash/')):
        trash_action(op.path,op.action=='restore')
        return {'ok':True}
    # MTP is a read-only source; only copying into the personal Workspace is allowed.
    if op.action=='copy' and op.path.startswith('@volumes/mtp'):
        src=parts(op.path)
        if len(src)<3 or not any(v['name']==src[1] and v['filesystem']=='mtp' for v in volumes()):raise HTTPException(403,'Telefone MTP indisponível.')
        dest=normal_path(op.destination)
        with directory(src[:-1]) as fd, directory(dest) as dst:
            vacant(dst,src[-1]);copy_item(fd,src[-1],dst,src[-1])
        return {'ok':True}
    src=normal_path(op.path)
    if op.action in ('mkdir','create'):
        name=filename(op.name)
        with directory(src) as fd:
            if op.action=='mkdir':
                os.mkdir(name,0o700,dir_fd=fd)
            else:
                with os.fdopen(os.open(name,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600,dir_fd=fd),'w',encoding='utf8') as file:
                    file.write(op.content)
        return {'ok':True}
    if not src or len(src)==1 and src[0] in FOLDERS and op.action in ('remove','trash','move','rename'):
        raise HTTPException(400,'As bibliotecas padrão do Workspace são protegidas.')
    name=src[-1]
    with directory(src[:-1]) as fd:
        if op.action=='remove':
            erase(fd,name)
        elif op.action=='trash':
            key=uuid.uuid4().hex
            with directory([]) as home_fd:
                try: os.mkdir(BIN,0o700,dir_fd=home_fd)
                except FileExistsError: pass
            with directory([BIN]) as bin_fd:
                os.mkdir(key,0o700,dir_fd=bin_fd)
                try:
                    with directory([BIN,key]) as slot:
                        with os.fdopen(os.open('origem.json',os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600,dir_fd=slot),'w') as file:
                            json.dump(op.path,file)
                        move_item(fd,name,slot,'item')
                except Exception:
                    with directory([BIN,key]) as slot:
                        if 'item' not in os.listdir(slot):erase(bin_fd,key)
                    raise
        else:
            dest=src[:-1] if op.action=='rename' else normal_path(op.destination)
            target=filename(op.name) if op.action=='rename' else name
            if dest[:len(src)]==src:
                raise HTTPException(409,'Destino dentro da própria origem.')
            with directory(dest) as dst:
                if op.action=='copy' and src[:-1]==dest:
                    stem,ext=os.path.splitext(name)
                    target=f'{stem} (cópia){ext}'
                    index=2
                    while target in os.listdir(dst):
                        target=f'{stem} (cópia {index}){ext}'
                        index+=1
                if op.action!='copy' and dest==src[:-1] and target==name:
                    return {'ok':True}
                vacant(dst,target)
                if op.action=='copy':
                    copy_item(fd,name,dst,target)
                else:
                    move_item(fd,name,dst,target)
    return {'ok':True}

@router.get('/conteudo')
def content(path: str, model: bool = False):
    if path=='@remote' or path.startswith('@remote/'):
        return remotos.read(path)
    import base64
    names=parts(path)
    if not names or names==['@system'] or names[0]=='@volumes' and len(names)<3:
        raise HTTPException(400,'Selecione um arquivo.')
    with directory(names[:-1]) as fd:
        source=os.open(names[-1],os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=fd)
        try:
            info = os.fstat(source)
            if not stat.S_ISREG(info.st_mode):
                raise HTTPException(400,'Selecione um arquivo regular.')
            if model and names[-1].lower().endswith(('.glb','.gltf')):
                if info.st_size > 3*1024*1024:
                    raise HTTPException(413, 'Modelo excede o limite da prévia.')
                with os.fdopen(source,'rb',closefd=False) as stream:
                    raw=stream.read(3*1024*1024+1)
                if len(raw)>3*1024*1024:
                    raise HTTPException(413, 'Modelo excede o limite da prévia.')
                mime='model/gltf-binary' if names[-1].lower().endswith('.glb') else 'model/gltf+json'
                return {'src':inline_media(raw,mime),'content':''}
            cache = media_cache(info)
            for name, mime in (('view.png','image/png'),('view.webm','video/webm'),('view.ogg','audio/ogg')):
                try:
                    with (cache/name).open('rb') as rendered:
                        data = rendered.read(3*1024*1024+1)
                except FileNotFoundError:
                    continue
                if len(data) <= 3*1024*1024:
                    return {'src':inline_media(data,mime),'mediaType':mime.split('/')[0],'playerPath':player_path(mime),'content':''}
            with os.fdopen(source,'rb',closefd=False) as file:
                data=file.read(3*1024*1024+1)
        finally:
            os.close(source)
    if len(data)>3*1024*1024:
        raise HTTPException(413,'A prévia aceita arquivos até 3 MiB.')
    for signature,mime in [(b'\x89PNG\r\n\x1a\n','image/png'),(b'\xff\xd8\xff','image/jpeg'),(b'GIF87a','image/gif'),(b'GIF89a','image/gif')]:
        if data.startswith(signature):
            return {'src':'data:'+mime+';base64,'+base64.b64encode(data).decode(),'content':''}
    mime = MEDIA_MIME.get(os.path.splitext(names[-1])[1].lower())
    if mime:
        return {'src':inline_media(data,mime),'mediaType':mime.split('/')[0],'playerPath':player_path(mime),'content':''}
    try:
        if b'\0' not in data:
            return {'content':data.decode('utf-8'),'src':None}
    except UnicodeDecodeError:
        pass
    raise HTTPException(415,'Este formato ainda não possui visualizador.')


# Read-only workspace analysis used by Discos. The existing user-scoped worker
# handles personal files; the system-wide inventory worker remains unprivileged.
@router.get('/analysis')
def workspace_analysis(path: str = ''):
    import heapq
    import time
    names=normal_path(path)
    if any(n.startswith('.') for n in names):raise HTTPException(403,'Diretório reservado.')
    counts={'entries':0,'skipped':0,'partial':False}
    deadline=time.monotonic()+4
    seen=set(); biggest=[]
    # The six approved libraries may themselves be ZFS datasets (different
    # device IDs). Never cross arbitrary nested mounts or symbolic links.
    library_devices={}
    with directory([]) as rootfd:
        rootdev=os.fstat(rootfd).st_dev
        usage=os.fstatvfs(rootfd)
    for library in remotos.LIBRARY_NAMES:
        try:
            with directory([library]) as libfd:library_devices[library]=os.fstat(libfd).st_dev
        except (OSError,HTTPException):pass
    with directory(names) as start:
        expected=library_devices.get(names[0],rootdev) if names else rootdev
        if os.fstat(start).st_dev!=expected:raise HTTPException(403,'Volume fora do Workspace.')
        def visit(fd,level,prefix,device):
            total=0; children=[]
            if level>100 or time.monotonic()>deadline or counts['entries']>=35000:
                counts['partial']=True;return 0,children
            with os.scandir(fd) as entries:
                for e in entries:
                    if time.monotonic()>deadline or counts['entries']>=35000:
                        counts['partial']=True;break
                    if e.name.startswith('.'):
                        continue
                    counts['entries']+=1
                    rel=prefix+'/'+e.name if prefix else e.name
                    try:
                        st=e.stat(follow_symlinks=False)
                        child_device=library_devices.get(e.name,device) if not names and level==0 else device
                        if st.st_dev!=child_device or stat.S_ISLNK(st.st_mode):continue
                        if stat.S_ISDIR(st.st_mode):
                            child=os.open(e.name,DIRECTORY,dir_fd=fd)
                            try:size,nested=visit(child,level+1,rel,child_device)
                            finally:os.close(child)
                            kind='directory';identity=None
                        elif stat.S_ISREG(st.st_mode):
                            key=(st.st_dev,st.st_ino)
                            if st.st_nlink>1:
                                if key in seen:continue
                                seen.add(key)
                            size=st.st_blocks*512;nested=[];kind='file'
                            identity=f'{st.st_dev}:{st.st_ino}:{st.st_size}:{st.st_mtime_ns}'
                            if size:
                                item=(size,rel,identity)
                                if len(biggest)<300:heapq.heappush(biggest,item)
                                elif item>biggest[0]:heapq.heapreplace(biggest,item)
                        else:continue
                        total+=size
                        if level<3 and size:
                            children.append({'name':e.name,'size':size,'kind':kind,'children':nested,'identity':identity})
                    except OSError:counts['skipped']+=1
            children.sort(key=lambda item:item['size'],reverse=True)
            if len(children)>30:
                children=children[:30]+[{'name':'…','kind':'other','size':sum(x['size'] for x in children[30:]),'children':[]}]
            return total,children
        size,children=visit(start,0,'',expected)
    return {'usage':{'total':usage.f_blocks*usage.f_frsize,'free':usage.f_bavail*usage.f_frsize,'used':(usage.f_blocks-usage.f_bfree)*usage.f_frsize},'root':'Workspace','path':path,'size':size,'children':children,'largest':[{'path':rel,'size':n,'identity':identity} for n,rel,identity in sorted(biggest,reverse=True)],**counts,'partial':counts['partial'] or counts['skipped']>0,'personal':True}


class AnalysisTrash(BaseModel):
    path: str
    identity: str

@router.post('/analysis/trash')
def trash_analysis_file(value: AnalysisTrash):
    names=normal_path(value.path)
    if not names or any(n.startswith('.') for n in names):raise HTTPException(403,'Arquivo protegido.')
    with directory([]) as rootfd:
        rootdev=os.fstat(rootfd).st_dev
    with directory(names[:-1]) as fd:
        st=os.stat(names[-1],dir_fd=fd,follow_symlinks=False)
        identity=f'{st.st_dev}:{st.st_ino}:{st.st_size}:{st.st_mtime_ns}'
        if not stat.S_ISREG(st.st_mode) or st.st_dev!=rootdev or identity!=value.identity:
            raise HTTPException(409,'O arquivo mudou ou não está disponível. Atualize a análise.')
    return operate(Operation(action='trash',path=value.path))


class EditFile(BaseModel):
    path:str
    content:str
    expected_size:int
    expected_mtime:str

@router.post('/edit')
def edit_file(value:EditFile):
    if value.path.startswith('@remote/'):
        return remotos.operation(remotos.RemoteOperation(action='write',path=value.path,content=value.content,
                                  expected_size=value.expected_size,expected_mtime=value.expected_mtime,confirm=True))
    names=normal_path(value.path)
    if not names or any(n.startswith('.') for n in names):raise HTTPException(403,'Arquivo protegido.')
    data=value.content.encode('utf-8')
    if len(data)>3*1024*1024:raise HTTPException(413,'O editor aceita até 3 MiB.')
    with directory(names[:-1]) as fd:
        name=names[-1];info=os.stat(name,dir_fd=fd,follow_symlinks=False)
        if not stat.S_ISREG(info.st_mode) or info.st_size>3*1024*1024:raise HTTPException(400,'Selecione um arquivo de texto.')
        if info.st_size!=value.expected_size or datetime.fromtimestamp(info.st_mtime,timezone.utc).isoformat()!=value.expected_mtime:
            raise HTTPException(409,'O arquivo foi alterado. Reabra antes de salvar.')
        temp='.saci-edit-'+uuid.uuid4().hex
        try:
            editfd=os.open(temp,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600,dir_fd=fd)
            with os.fdopen(editfd,'wb') as stream:
                stream.write(data);stream.flush();os.fsync(stream.fileno())
                os.fchmod(stream.fileno(),stat.S_IMODE(info.st_mode)&0o777)
            check=os.stat(name,dir_fd=fd,follow_symlinks=False)
            if (check.st_ino,check.st_size,check.st_mtime_ns)!=(info.st_ino,info.st_size,info.st_mtime_ns):
                raise HTTPException(409,'O arquivo foi alterado. Reabra antes de salvar.')
            os.replace(temp,name,src_dir_fd=fd,dst_dir_fd=fd)
        finally:
            try:os.unlink(temp,dir_fd=fd)
            except FileNotFoundError:pass
    busca.dirty.set()
    return {'ok':True}


class BinaryWrite(BaseModel):
    path: str = ''
    name: str
    content_b64: str


@router.post('/binario')
def write_binary(value: BinaryWrite):
    """Salva arquivo binário (até 64 MiB) exclusivamente dentro do Workspace do usuário."""
    import base64
    folder = normal_path(value.path) if value.path else []
    name = filename(value.name)
    if any(n.startswith('.') for n in (*folder, name)):
        raise HTTPException(403, 'Arquivo protegido.')
    try:
        data = base64.b64decode(value.content_b64, validate=True)
    except Exception:
        raise HTTPException(400, 'Conteúdo base64 inválido.')
    if len(data) > 64 * 1024 * 1024:
        raise HTTPException(413, 'Arquivo excede o limite de 64 MiB.')
    with directory(folder) as fd:
        temp = '.saci-bin-' + uuid.uuid4().hex
        try:
            outfd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=fd)
            with os.fdopen(outfd, 'wb') as stream:
                stream.write(data)
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(temp, name, src_dir_fd=fd, dst_dir_fd=fd)
        finally:
            try:
                os.unlink(temp, dir_fd=fd)
            except FileNotFoundError:
                pass
    busca.dirty.set()
    saved = '/'.join(filter(None, (value.path.strip('/'), name)))
    return {'ok': True, 'path': saved, 'size': len(data)}

def import_demo_media():
    """Copy only the checksum-verified media fixture from the readonly VM share."""
    import hashlib
    import tempfile
    root=Path('/mnt/saci-apps')
    source=root/'amostras-multimidia'
    marker=source/'request.json'
    if not os.path.ismount(root) or not os.statvfs(root).f_flag & os.ST_RDONLY or not marker.is_file():return
    if marker.is_symlink() or marker.stat().st_size>1024:return
    request=json.loads(marker.read_text()).get('id','')
    if not re.fullmatch(r'[a-f0-9]{32}',request):return
    state=Path(ACCOUNT.pw_dir)/'.local/state/paje/saci-demo.json'
    if state.is_file() and not state.is_symlink() and json.loads(state.read_text()).get('id')==request:return
    workspace=Path(WORKSPACE)
    manifest=json.loads((source/'fontes.json').read_text())
    if not isinstance(manifest,list) or len(manifest)>1000:raise ValueError('Manifesto de amostras inválido.')
    imported=0;conflicts=0
    for row in manifest:
        folder,name,digest=(row[k] for k in ('folder','name','sha256'))
        if folder not in ('Pictures','Music','Videos') or Path(name).name!=name or name.startswith('.') or not re.fullmatch(r'[a-f0-9]{64}',digest):raise ValueError('Amostra inválida.')
        src=source/folder/name; dest=workspace/folder/name
        if src.is_symlink() or not src.is_file() or src.stat().st_size>100*1024*1024:raise ValueError('Amostra inválida.')
        if dest.parent.is_symlink() or not dest.parent.is_dir():raise ValueError('Biblioteca indisponível.')
        if dest.is_symlink():conflicts+=1;continue
        if not dest.exists():
            with tempfile.NamedTemporaryFile(dir=dest.parent) as tmp:
                with src.open('rb') as stream:shutil.copyfileobj(stream,tmp)
                tmp.flush();os.fsync(tmp.fileno())
                if hashlib.sha256(Path(tmp.name).read_bytes()).hexdigest()!=digest:raise ValueError('Checksum da amostra inválido.')
                try:os.link(tmp.name,dest)
                except FileExistsError:pass
        if not dest.is_file() or hashlib.sha256(dest.read_bytes()).hexdigest()!=digest:conflicts+=1;continue
        target=media_cache(dest.stat());target.mkdir(parents=True,exist_ok=True)
        suffix={'Pictures':'png','Music':'ogg','Videos':'webm'}[folder]
        for ext,fname in [('jpg','poster.jpg'),(suffix,'view.'+suffix)]:
            item=source/'cache'/(digest+'.'+ext)
            if item.is_file() and not item.is_symlink():
                with tempfile.NamedTemporaryFile(dir=target,delete=False) as tmp:
                    with item.open('rb') as stream:shutil.copyfileobj(stream,tmp)
                os.replace(tmp.name,target/fname)
        imported+=1
    state.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.NamedTemporaryFile('w',dir=state.parent,delete=False) as tmp:
        json.dump({'id':request,'imported':imported,'conflicts':conflicts},tmp);path=tmp.name
    os.replace(path,state)

@router.on_event('startup')
async def start_demo_media():
    import asyncio
    global demo_media_task
    async def job():
        while True:
            try:await asyncio.to_thread(import_demo_media)
            except Exception:pass
            await asyncio.sleep(5)
    demo_media_task=asyncio.create_task(job())

@router.on_event('shutdown')
async def stop_demo_media():
    if globals().get('demo_media_task'):demo_media_task.cancel()

@router.get('/demo-media')
def demo_media_status():
    state=Path(ACCOUNT.pw_dir)/'.local/state/paje/saci-demo.json'
    try:return json.loads(state.read_text())
    except (OSError,ValueError):return {'imported':0,'conflicts':0}


@router.get('/git-history', tags=['Workspace · Git'], summary='Ler o ramo e os últimos 50 commits da pasta')
def git_history(path: str):
    from servidor.git_history import history
    names = normal_path(path)
    if any(n.startswith(('.', '@')) for n in names):
        raise HTTPException(403, 'Selecione uma pasta de projeto.')
    return history(directory, names)



class OpenReport(BaseModel):
    path: str = Field(max_length=2048)
    reason: Literal['missing-file', 'missing-handler']
    mime: str = Field(default='', max_length=130)
    matches: list[str] = Field(default_factory=list, max_length=32)
    catalog_checked: bool = False


@router.post('/relatorios/abertura')
def report_open_file(data: OpenReport):
    names = normal_path(data.path)
    if not names or any(name.startswith(('.', '@')) for name in names):
        raise HTTPException(400, 'Selecione um arquivo do Workspace.')

    def line(value):
        return ''.join(ch for ch in value if ch.isprintable()).strip()

    reason = ('O arquivo não foi encontrado no caminho informado.' if data.reason == 'missing-file'
              else 'Nenhum aplicativo compatível está associado a este tipo de arquivo.')
    content = ['Relatório de abertura de arquivo', '', f'Arquivo: {line(data.path)}',
               f'Formato: {line(data.mime) or "MIME não identificado"}', reason, '']
    if data.matches:
        content += ['Aplicativos encontrados no catálogo da Loja:'] + ['- '+line(name)[:180] for name in data.matches]
    elif data.catalog_checked:
        content.append('Nenhum aplicativo compatível foi encontrado no catálogo sincronizado.')
    else:
        content.append('A consulta ao catálogo não estava disponível.')
    content += ['', 'Próximos passos:']
    if data.reason == 'missing-file':
        content.append('- Localize o arquivo no Workspace e tente abri-lo pelo caminho atual.')
    content += ['- Consulte a Loja e, se houver um leitor instalado, use Configurações > Aplicativos padrão > Tipos MIME.',
                '- Para integrar um aplicativo, declare os formatos aceitos em mimeTypes no tribo.json e implemente a abertura pelo Evento de arquivos do desktop.']
    name = 'relatorio-abertura-' + datetime.now(timezone.utc).strftime('%Y%m%d-%H%M%S') + '-' + uuid.uuid4().hex[:8] + '.txt'
    with directory([]) as fd:
        try:
            os.mkdir('Documents',0o700,dir_fd=fd)
        except FileExistsError:
            pass
    with directory(['Documents']) as fd:
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
        with os.fdopen(os.open(name,flags,0o600,dir_fd=fd),'w',encoding='utf-8') as output:
            output.write('\n'.join(content)+'\n')
    return {'path':'Documents/'+name}
