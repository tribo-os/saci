"""Índice de nomes e metadados do Workspace para o worker da conta."""

from contextlib import contextmanager, suppress
from datetime import date, datetime, timezone
import errno
import fcntl
import logging
import os
import re
import stat
import subprocess
from threading import Event, Thread
import time
from typing import Literal
import unicodedata

from fastapi import HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.exc import SQLAlchemyError

MAX_RESULTS = 200
CURRENT_FOLDER_LIMIT = 4000
UPSERT = '''
    INSERT INTO file_index VALUES (?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(path) DO UPDATE SET parent=excluded.parent,name=excluded.name, folded=excluded.folded,
      kind=excluded.kind,ext=excluded.ext,size=excluded.size,mtime=excluded.mtime,
      birth=excluded.birth,mode=excluded.mode,generation=excluded.generation
    WHERE excluded.generation >= file_index.generation
'''
dirty = Event()
ready = Event()
scanning = Event()
last_error = None
dirty.set()


class Search(BaseModel):
    path: str = Field(default='', max_length=2048)
    query: str = Field(default='', max_length=200)
    match: Literal['contains', 'starts', 'ends', 'exact', 'regex'] = 'contains'
    kind: Literal['all', 'file', 'dir'] = 'all'
    extensions: str = Field(default='', max_length=200)
    date_kind: Literal['mtime', 'birth'] = 'mtime'
    date_from: date | None = None
    date_to: date | None = None
    permissions: str = Field(default='', pattern=r'^(?:[0-7]{3,4})?$')
    permission_match: Literal['contains', 'exact'] = 'contains'
    tags: str = Field(default='', max_length=500)
    collection: str = Field(default='', max_length=64)
    recursive: bool = True
    hidden: bool = False


def fold(value):
    return unicodedata.normalize('NFC', value.casefold())


def personal_device(fs, parent, name, device, info):
    # The installer can mount each standard Workspace library on its own ZFS dataset.
    return info.st_dev == device or (not parent and name in fs.FOLDERS and stat.S_ISDIR(info.st_mode))


@contextmanager
def indexed_directory(fs, path):
    with fs.directory([]) as root:
        fd = os.dup(root)
        try:
            parent = ''
            device = os.fstat(fd).st_dev
            for part in fs.parts(path):
                if part == '.zfs' or (not parent and part in (fs.BIN, '.Trash')):
                    raise HTTPException(422, 'Escolha uma pasta pessoal do Workspace.')
                try:
                    child = os.open(part, fs.DIRECTORY, dir_fd=fd)
                except PermissionError as error:
                    raise HTTPException(403, 'Sem permissão para ler esta pasta.') from error
                except OSError as error:
                    if error.errno not in (errno.ENOENT, errno.ENOTDIR, errno.ELOOP):
                        raise
                    raise HTTPException(404, 'Pasta indisponível.') from error
                os.close(fd)
                fd = child
                info = os.fstat(fd)
                if not personal_device(fs, parent, part, device, info):
                    raise HTTPException(422, 'Escolha uma pasta pessoal do Workspace.')
                device = info.st_dev
                parent = '/'.join(filter(None, (parent, part)))
            yield fd, device
        finally:
            os.close(fd)


def folder_items(fs, fd, path, generation, device):
    with os.scandir(fd) as children:
        for child in children:
            if child.name == '.zfs' or (not path and child.name in (fs.BIN, '.Trash')):
                continue
            if any(0xD800 <= ord(char) <= 0xDFFF for char in child.name):
                continue
            try:
                info = child.stat(follow_symlinks=False)
            except (PermissionError, FileNotFoundError):
                continue
            is_dir = stat.S_ISDIR(info.st_mode)
            if not (is_dir or stat.S_ISREG(info.st_mode)) or not personal_device(fs, path, child.name, device, info):
                continue
            key = '/'.join(filter(None, (path, child.name)))
            row = (key, path, child.name, fold(child.name), 'dir' if is_dir else 'file',
                   fold(os.path.splitext(child.name)[1][1:]) if not is_dir else '', info.st_size,
                   info.st_mtime, getattr(info, 'st_birthtime', None), info.st_mode, generation)
            yield child.name, info, row


def scan_folder(fs, fd, path, generation, device, depth=0):
    for name, info, row in folder_items(fs, fd, path, generation, device):
        yield row
        if stat.S_ISDIR(info.st_mode) and depth < 127:
            try:
                sub = os.open(name, fs.DIRECTORY, dir_fd=fd)
            except OSError as error:
                if error.errno not in (errno.EACCES, errno.ENOENT, errno.ENOTDIR, errno.ELOOP):
                    raise
                continue
            try:
                opened = os.fstat(sub)
                if (info.st_dev, info.st_ino) == (opened.st_dev, opened.st_ino):
                    yield from scan_folder(fs, sub, row[0], generation, opened.st_dev, depth+1)
            finally:
                os.close(sub)


def initialize(c):
    c.exec_driver_sql('''
        CREATE TABLE IF NOT EXISTS file_index (
            path TEXT PRIMARY KEY, parent TEXT, name TEXT, folded TEXT, kind TEXT,
            ext TEXT, size INT, mtime REAL, birth REAL, mode INT, generation INT)''')
    c.exec_driver_sql('CREATE INDEX IF NOT EXISTS files_parent ON file_index(parent)')
    c.exec_driver_sql('CREATE INDEX IF NOT EXISTS files_ext ON file_index(ext)')
    c.exec_driver_sql('CREATE INDEX IF NOT EXISTS files_mtime ON file_index(mtime)')
    c.exec_driver_sql('CREATE INDEX IF NOT EXISTS files_name ON file_index(folded,path)')


def current_folder(fs, path):
    generation = time.time_ns()
    deadline = time.monotonic() + 1.5
    rows = []
    complete = True
    with indexed_directory(fs, path) as (fd, device):
        for _, _, row in folder_items(fs, fd, path, generation, device):
            if len(rows) >= CURRENT_FOLDER_LIMIT or time.monotonic() >= deadline:
                complete = False
                break
            rows.append(row)
    return rows, generation, complete


def sync_folder(c, path, snapshot):
    rows, generation, complete = snapshot
    initialize(c)
    if rows:
        c.exec_driver_sql(UPSERT, rows)
    if complete:
        c.exec_driver_sql('DELETE FROM file_index WHERE parent=? AND generation<?', (path, generation))


def index_loop(fs, database, tags_lock):
    global last_error
    folder = fs.TAG_FILE.parent
    folder.mkdir(parents=True, exist_ok=True, mode=0o700)
    while True:
        dirty.wait(timeout=60)
        scanning.set()
        dirty.clear()
        try:
            fd = os.open(folder / '.file-index.lock', os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
            with os.fdopen(fd, 'rb') as lockfile:
                fcntl.flock(lockfile, fcntl.LOCK_EX | fcntl.LOCK_NB)
                with tags_lock:
                    engine = database()
                with engine.begin() as c:
                    initialize(c)
                generation = time.time_ns()
                batch = []
                with fs.directory([]) as root:
                    for row in scan_folder(fs, root, '', generation, os.fstat(root).st_dev):
                        batch.append(row)
                        if len(batch) == 500:
                            with engine.begin() as c:
                                c.exec_driver_sql(UPSERT, batch)
                            ready.set()
                            batch = []
                with engine.begin() as c:
                    if batch:
                        c.exec_driver_sql(UPSERT, batch)
                    c.exec_driver_sql('DELETE FROM file_index WHERE generation<?', (generation,))
                ready.set()
                last_error = None
        except BlockingIOError:
            # Outro worker da mesma conta está atualizando o mesmo índice.
            with suppress(SQLAlchemyError), tags_lock, database().connect() as c:
                if c.exec_driver_sql("SELECT 1 FROM sqlite_master WHERE name='file_index'").first():
                    ready.set()
        except (HTTPException, OSError, RuntimeError, SQLAlchemyError) as error:
            last_error = 'Não foi possível reindexar os arquivos. Tente novamente.'
            logging.warning('Índice do Workspace: %s', error)
        finally:
            scanning.clear()


def status(connection):
    count = connection.exec_driver_sql('SELECT count(*) FROM file_index').scalar() if ready.is_set() else 0
    return dict(active=dirty.is_set() or scanning.is_set(), count=count, error=last_error)


def reindex():
    global last_error
    last_error = None
    dirty.set()


def start(fs, database, tags_lock):
    Thread(target=index_loop, args=(fs, database, tags_lock), daemon=True, name='saci-file-index').start()


def tags_filter(clauses, params, groups):
    for kind, values in groups.items():
        if not values:
            continue
        placeholders = ','.join('?' for _ in values)
        count = '(SELECT count(*) FROM links WHERE path=file_index.path AND id IN (' + placeholders + '))'
        clauses.append(count + {'all_of': '=?', 'any_of': '>0', 'exclude': '=0'}[kind])
        params.extend(sorted(values))
        if kind == 'all_of':
            params.append(len(values))


def filters(c, options, normalize_tag):
    clauses, params = [], []
    if options.path:
        clauses += ['path>=?', 'path<?']
        params += [options.path + '/', options.path + '0']
    if not options.recursive:
        clauses.append('parent=?')
        params.append(options.path)
    if not options.hidden:
        clauses.append("substr(path,1,1)<>'.' AND instr(path,'/.')=0")
    if options.kind != 'all':
        clauses.append('kind=?')
        params.append(options.kind)
    extensions = {fold(ext.lstrip('.')) for ext in re.split(r'[\s,]+', options.extensions) if ext.lstrip('.')}
    if extensions:
        clauses.append('ext IN (' + ','.join('?' for _ in extensions) + ')')
        params.extend(sorted(extensions))
    needle = fold(options.query)
    if needle and options.match != 'regex':
        expression = {'contains': 'instr(folded,?)>0', 'starts': 'instr(folded,?)=1',
                      'ends': 'substr(folded,-length(?))=?', 'exact': 'folded=?'}[options.match]
        clauses.append(expression)
        params.extend([needle] * expression.count('?'))
    if options.date_to == date.max:
        raise HTTPException(422, 'Informe uma data final válida.')
    if options.date_from and options.date_to and options.date_from > options.date_to:
        raise HTTPException(422, 'A data inicial deve ser anterior à data final.')
    for day, comparison, offset in ((options.date_from, '>=', 0), (options.date_to, '<', 1)):
        if day:
            clauses.append(f'{options.date_kind}{comparison}?')
            params.append(datetime.fromordinal(day.toordinal() + offset).timestamp())
    if options.permissions:
        bits = int(options.permissions, 8)
        mask = 0o7777 if options.permission_match == 'exact' else bits
        clauses.append('(mode & ?) = ?')
        params.extend((mask, bits))
    if options.tags:
        groups = {'all_of': set(), 'any_of': set(), 'exclude': set()}
        for term in options.tags.split(','):
            term = term.strip()
            if term:
                key = {'|': 'any_of', '-': 'exclude'}.get(term[0], 'all_of')
                groups[key].add(normalize_tag(term if key == 'all_of' else term[1:])[0])
        tags_filter(clauses, params, groups)
    if options.collection:
        groups = {'all_of': set(), 'any_of': set(), 'exclude': set()}
        for tag, kind in c.exec_driver_sql('SELECT tag,kind FROM filters WHERE collection=?',(normalize_tag(options.collection)[0],)):
            groups[kind].add(tag)
        if not any(groups.values()):
            raise HTTPException(422, 'A coleção escolhida não está disponível.')
        tags_filter(clauses, params, groups)
    return clauses, params


def regex_names(pattern, rows, deadline):
    if any(char in pattern for char in '\x00\n\r'):
        raise HTTPException(422, 'Informe uma expressão regular em uma única linha.')
    try:
        check = subprocess.run(
            ['/usr/bin/grep', '-aEiz', '-e', pattern], input=b'\x00'.join(os.fsencode(row['name']) for row in rows) + b'\x00',
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            timeout=max(0.05, deadline-time.monotonic()), env={'LC_ALL': 'C.UTF-8'},
        )
    except subprocess.TimeoutExpired as error:
        raise HTTPException(422, 'A expressão demorou demais. Simplifique a busca.') from error
    if check.returncode not in (0, 1):
        raise HTTPException(422, 'Expressão regular inválida. Use a sintaxe POSIX estendida.')
    return set(check.stdout.split(b'\x00'))


def search_index(c, options, normalize_tag, decorate):
    if not c.exec_driver_sql("SELECT 1 FROM sqlite_master WHERE name='file_index'").first():
        if last_error:
            raise HTTPException(503, last_error)
        return dict(items=[], indexing=True, limited=False)
    clauses, values = filters(c, options, normalize_tag)
    sql = 'SELECT * FROM file_index'
    if clauses:
        sql += ' WHERE ' + ' AND '.join(clauses)
    sql += ' ORDER BY folded,path'
    regex = options.match == 'regex' and bool(options.query)
    candidates = c.exec_driver_sql(sql if regex else sql + f' LIMIT {MAX_RESULTS + 1}', tuple(values)).mappings()
    rows = []
    if regex:
        deadline = time.monotonic() + 3
        while len(rows) <= MAX_RESULTS:
            batch = candidates.fetchmany(500)
            names = regex_names(options.query, batch, deadline)
            rows.extend(row for row in batch if os.fsencode(row['name']) in names)
            if not batch or len(rows) > MAX_RESULTS:
                break
            if time.monotonic() >= deadline:
                raise HTTPException(422, 'A expressão demorou demais. Restrinja a busca a uma pasta ou extensão.')
    else:
        rows = list(candidates)
    items = [dict(path=row['path'], parent=row['parent'], name=row['name'], type=row['kind'],
                  size=row['size'], mtime=datetime.fromtimestamp(row['mtime'],timezone.utc).isoformat() if row['mtime'] is not None else '',
                  permissions=stat.filemode(row['mode']) if row['mode'] is not None else '', hidden=row['name'].startswith('.'), src='')
             for row in rows[:MAX_RESULTS]]
    return dict(items=decorate(c, items), indexing=not last_error and (not ready.is_set() or dirty.is_set() or scanning.is_set()), limited=len(rows) > MAX_RESULTS)
