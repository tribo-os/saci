"""Desktop file formats and per-account choices, updated with the Saci package."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import pwd
import re
import sqlite3

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

router = APIRouter(prefix='/formatos')
APP_ROOTS = (Path('/usr/tribo/apps'), Path('/var/db/saci-webapps'))
ICON_ROOTS = (Path('/usr/tribo/frontend'), Path('/usr/local/share/saci-installer/ui'))
EPUB = 'application/epub+zip'
READER = 'tribo-os--3bd718f5e91b4ce397db725d33ae1f48'
ACCOUNT = Path(pwd.getpwuid(os.geteuid()).pw_dir)

FILE_TYPES = {
    'audio/mpeg': ('audio','mp3 mp2'), 'audio/flac': ('audio','flac'),
    'audio/wav': ('audio','wav'), 'audio/ogg': ('audio','ogg oga opus'),
    'audio/mp4': ('audio','m4a'), 'audio/aac': ('audio','aac'),
    'video/mp4': ('video','mp4 m4v'), 'video/webm': ('video','webm'),
    'video/ogg': ('video','ogv'), 'video/x-matroska': ('video','mkv'),
    'video/quicktime': ('video','mov'), 'video/x-msvideo': ('video','avi'),
    'image/jpeg': ('image','jpg jpeg'), 'image/png': ('image','png'),
    'image/webp': ('image','webp'), 'image/gif': ('image','gif'),
    'image/svg+xml': ('image','svg'), 'image/avif': ('image','avif'),
    'application/pdf': ('document','pdf'), 'text/plain': ('document','txt'),
    'application/epub+zip': ('document','epub'),
    'text/markdown': ('document','md markdown'), 'text/csv': ('document','csv'),
    'application/vnd.oasis.opendocument.text': ('document','odt'),
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ('document','docx'),
    'model/gltf+json': ('model','gltf'), 'model/gltf-binary': ('model','glb'),
    'model/obj': ('model','obj'), 'application/x-blender': ('model','blend'),
}
DEFAULT_ICONS={'epub':'ebook','pdf':'pdf','txt':'text','csv':'csv','svg':'vector','gltf':'3d-model',
               'glb':'3d-model','obj':'3d-model','blend':'3d-model'}


MIME_NAME = re.compile(r'[a-z0-9][a-z0-9!#$&^_.+-]{0,63}/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}')
EXTENSION = re.compile(r'[a-z0-9][a-z0-9_+-]{0,23}')
MIME_GROUPS = {'audio':'audio', 'video':'video', 'image':'image', 'model':'model'}


@contextmanager
def database():
    directory = ACCOUNT / '.local/share/tribo'
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    path = directory / 'associacoes.sqlite3'
    fd = os.open(path, os.O_NOFOLLOW | os.O_CREAT | os.O_RDWR, 0o600)
    os.close(fd)
    connection = sqlite3.connect(path, timeout=5)
    try:
        with connection:
            connection.execute('CREATE TABLE IF NOT EXISTS formats (mime TEXT PRIMARY KEY, extensions TEXT, icon TEXT, handler TEXT, decision TEXT)')
            yield connection
    finally:
        connection.close()


def installed_handlers():
    root = next((path for path in APP_ROOTS if path.is_dir()), None)
    if root is None:
        return []
    apps = []
    for path in sorted(root.iterdir()):
        if not re.fullmatch(r'[a-z][a-z0-9-]{0,47}', path.name) or (root / (path.name + '.link')).exists():
            continue
        install_name = path.name
        try:
            path = path.resolve(strict=True)
            receipt = path / '.origem-git.json'
            manifest = path / 'tribo.json'
            if path.parent != root.resolve() or not (path / 'index.html').is_file():
                continue
            if any(p.stat().st_uid or p.stat().st_mode & 0o022 for p in (path, receipt, manifest)):
                continue
            origin = json.loads(receipt.read_text())
            data = json.loads(manifest.read_text())
            mount = {'tribo-os/saci': 'saci', 'tribo-os/discos': 'discos'}.get(origin['repositorio'], origin['id'])
            if (origin['publicador'] == 'tribo-os' and mount == install_name and origin['id'] == data['id']
                    and isinstance(data.get('mimeTypes'), list) and isinstance(data.get('nome'), str)):
                apps.append(dict(id=mount, name=data['nome'], types=data['mimeTypes']))
        except (OSError, ValueError, KeyError, TypeError):
            continue
    return apps


def get_icons():
    return sorted({p.stem for root in ICON_ROOTS
                   for p in (root / 'app/paje/icons/system/mimetypes').glob('mime-*.svg')
                   if re.fullmatch(r'mime-[a-z0-9-]+', p.stem)})


def model(connection):
    entries = {mime: (ext, icon, handler, decision) for mime, ext, icon, handler, decision in
               connection.execute('SELECT mime,extensions,icon,handler,decision FROM formats')}
    apps = installed_handlers()
    types, choices, defaults, overrides = {}, {}, {}, {}
    for mime in dict.fromkeys([*FILE_TYPES, *entries]):
        group, base = FILE_TYPES.get(mime, (MIME_GROUPS.get(mime.split('/')[0], 'document'), ''))
        extensions, icon, handler, decision = entries.get(mime, (None, None, None, None))
        exts = json.loads(extensions) if extensions is not None else base.split()
        default_icon = 'mime-' + DEFAULT_ICONS.get(next(iter(exts or base.split()), ''), group)
        ids = [app['id'] for app in apps if mime in app['types'] or mime.split('/')[0]+'/*' in app['types']]
        if mime == EPUB and READER in ids and handler != READER:
            ids.append(ids.pop(ids.index(READER)))
        choices[mime] = ids
        if handler is not None:
            defaults[mime] = handler
        if icon is not None:
            overrides[mime] = icon
        types[mime] = dict(group=group, extensions=exts, baseExtensions=base.split(), icon=icon or default_icon,
                           custom=mime not in FILE_TYPES, handler=handler if handler in ids else next(iter(ids), None))
    return dict(types=types, apps=apps, choices=choices, defaults=defaults, overrides=overrides, icons=get_icons())


class Change(BaseModel):
    kind: str = Field(max_length=12)
    key: str = Field(max_length=129)
    value: str = Field(default='', max_length=129)
    extensions: list[str] = Field(default_factory=list, max_length=12)
    icon: str | None = Field(default=None, max_length=48)


@router.get('')
def formats():
    with database() as connection:
        return model(connection)


def require_desktop(request):
    if request.headers.get('origin') != 'http://127.0.0.1:8000':
        raise HTTPException(403, 'Abra Aplicativos padrão no desktop.')


@router.post('')
def change_formats(change: Change, request: Request):
    require_desktop(request)
    mime = change.key.strip().lower()
    with database() as connection:
        connection.execute('BEGIN IMMEDIATE')
        current = model(connection)
        item = current['types'].get(mime)
        if change.kind == 'defaults' and item:
            if change.value and change.value not in current['choices'][mime]:
                raise HTTPException(409, 'Aplicativo não disponível para este formato.')
            set_field(connection, mime, 'handler', change.value)
        elif change.kind == 'type':
            extensions = list(dict.fromkeys(value.strip().lower().lstrip('.') for value in change.extensions))
            if change.value == 'add' and not mime and extensions:
                mime = 'application/x-' + extensions[0]
                item = current['types'].get(mime)
            if change.value == 'restore' and mime in FILE_TYPES:
                extensions = item['baseExtensions']
            if change.value == 'remove':
                if not item:
                    raise HTTPException(404, 'Formato não encontrado.')
                if item['custom']:
                    connection.execute('DELETE FROM formats WHERE mime=?', (mime,))
                else:
                    set_field(connection, mime, 'extensions', '[]')
            elif change.value in ('add', 'edit', 'restore'):
                if not MIME_NAME.fullmatch(mime) or not extensions or not all(EXTENSION.fullmatch(ext) for ext in extensions):
                    raise HTTPException(422, 'Informe extensões válidas, como .abc.')
                if change.value == 'add' and (item or len(current['types']) >= 256):
                    raise HTTPException(409, 'O formato já existe ou o limite foi atingido.')
                if change.value == 'edit' and not item:
                    raise HTTPException(404, 'Formato não encontrado.')
                reserved = {ext for key, other in current['types'].items() if key != mime
                            for ext in [*other['extensions'], *other['baseExtensions']]}
                if reserved.intersection(extensions):
                    raise HTTPException(409, 'Uma das extensões já pertence a outro formato.')
                if change.icon and change.icon not in current['icons']:
                    raise HTTPException(422, 'Escolha um ícone da lista.')
                set_field(connection, mime, 'extensions', None if change.value == 'restore' else json.dumps(extensions))
                if change.icon is not None:
                    set_field(connection, mime, 'icon', change.icon)
            else:
                raise HTTPException(422, 'Operação inválida.')
        else:
            raise HTTPException(422, 'Formato inválido.')
        return model(connection)


def set_field(connection, mime, field, value):
    if field not in ('extensions', 'icon', 'handler', 'decision'):
        raise ValueError(field)
    connection.execute(f'INSERT INTO formats(mime,{field}) VALUES (?,?) ON CONFLICT(mime) '
                       f'DO UPDATE SET {field}=excluded.{field}', (mime, value))


class DefaultDecision(BaseModel):
    answer: bool | None = None
    current: str | None = Field(default=None, max_length=48)


@router.post('/epub')
def epub_default(change: DefaultDecision, request: Request):
    require_desktop(request)
    with database() as connection:
        connection.execute('BEGIN IMMEDIATE')
        current = model(connection)
        options = current['choices'][EPUB]
        if READER not in options:
            return {'state': 'unavailable'}
        handler = current['defaults'].get(EPUB)
        active = handler if handler in options else change.current if change.current in options else next((app for app in options if app != READER), None)
        if active == READER:
            return {'state': 'default'}
        decision = connection.execute('SELECT decision FROM formats WHERE mime=?', (EPUB,)).fetchone()
        if decision and decision[0]:
            return {'state': 'decided'}
        if active:
            if change.answer is None:
                return {'state': 'ask', 'name': next(app['name'] for app in current['apps'] if app['id'] == active)}
            if change.answer:
                set_field(connection, EPUB, 'handler', READER)
            else:
                set_field(connection, EPUB, 'handler', active)
            set_field(connection, EPUB, 'decision', 'accepted' if change.answer else 'declined')
            return {'state': 'default' if change.answer else 'decided'}
        set_field(connection, EPUB, 'handler', READER)
        return {'state': 'default'}
