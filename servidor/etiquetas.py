"""Etiquetas do Workspace. Executado pelo worker da conta, nunca como serviço root."""
import os
import stat
import unicodedata
from threading import RLock
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import create_engine, URL
from sqlalchemy.pool import NullPool
from servidor import arquivos as fs, busca

router = APIRouter(tags=['Workspace · Etiquetas'])
lock = RLock()
engine = None


# Modelos da conta, sem criar ou alterar arquivos do usuário.
STARTER_TAGS = [
    ('Projetos', '#528CF1', None),
    ('Em andamento', '#2AB892', 'Projetos'),
    ('A revisar', '#E99C36', 'Projetos'),
    ('Áreas', '#BC86EC', None),
    ('Pessoal', '#D679BF', 'Áreas'),
    ('Profissional', '#548FE6', 'Áreas'),
    ('Estudos', '#8D83EC', 'Áreas'),
    ('Recursos', '#16AD99', None),
    ('Contato', '#32B7CB', 'Recursos'),
    ('Pesquisa', '#32AD85', 'Recursos'),
    ('Referência', '#ED8642', 'Recursos'),
    ('Arquivado', '#969EAF', None),
]
STARTER_COLLECTIONS = {
    'Contatos profissionais': {'Contato':'all_of', 'Profissional':'all_of'},
    'Pesquisas em andamento': {'Pesquisa':'all_of', 'Em andamento':'all_of', 'Arquivado':'exclude'},
    'Revisão pendente': {'A revisar':'all_of', 'Arquivado':'exclude'},
}


def seed_once(c):
    c.exec_driver_sql('CREATE TABLE IF NOT EXISTS presets (version INTEGER PRIMARY KEY)')
    if not c.exec_driver_sql('INSERT OR IGNORE INTO presets VALUES (1)').rowcount:
        return
    for name, color, parent in STARTER_TAGS:
        key = name.casefold()
        added = c.exec_driver_sql('INSERT OR IGNORE INTO tags VALUES (?,?,?)', (key,name,color)).rowcount
        if parent and added:
            c.exec_driver_sql('INSERT INTO hierarchy VALUES (?,?)', (key,parent.casefold()))
    for name, filters in STARTER_COLLECTIONS.items():
        key = name.casefold()
        if c.exec_driver_sql('INSERT OR IGNORE INTO collections VALUES (?,?)', (key,name)).rowcount:
            for tag,kind in filters.items():
                c.exec_driver_sql('INSERT INTO filters VALUES (?,?,?)', (key,tag.casefold(),kind))


def database():
    global engine
    if engine is None:
        folder = fs.TAG_FILE.parent
        folder.mkdir(parents=True, exist_ok=True, mode=0o700)
        path = folder / 'etiquetas.sqlite'
        os.close(os.open(path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600))
        db = create_engine(URL.create('sqlite', database=str(path)), poolclass=NullPool)
        with db.begin() as c:
            c.exec_driver_sql('CREATE TABLE IF NOT EXISTS tags (id TEXT PRIMARY KEY, name TEXT NOT NULL, color TEXT NOT NULL)')
            c.exec_driver_sql('CREATE TABLE IF NOT EXISTS links (path TEXT, id TEXT, PRIMARY KEY(path,id))')
            c.exec_driver_sql('CREATE INDEX IF NOT EXISTS by_tag ON links(id,path)')
            c.exec_driver_sql('CREATE TABLE IF NOT EXISTS hierarchy (child TEXT PRIMARY KEY, parent TEXT NOT NULL)')
            c.exec_driver_sql('CREATE TABLE IF NOT EXISTS collections (id TEXT PRIMARY KEY, name TEXT NOT NULL)')
            c.exec_driver_sql('CREATE TABLE IF NOT EXISTS filters (collection TEXT, tag TEXT, kind TEXT, PRIMARY KEY(collection, tag))')
            c.exec_driver_sql('CREATE TABLE IF NOT EXISTS seen (path TEXT PRIMARY KEY)')
            seed_once(c)
        engine = db
    return engine


def normalized(value):
    name = unicodedata.normalize('NFC', value.strip().lstrip('#').strip())
    if not 1 <= len(name) <= 64 or ',' in name or not name.isprintable():
        raise HTTPException(422, 'Etiqueta inválida.')
    return name.casefold(), name


def allowed(path):
    parts = path.split('/')
    return (len(parts) <= 128 and
            all(p and not p.startswith(('.', '@')) and '\x00' not in p and '\\' not in p for p in parts))


def check(path):
    if not allowed(path):
        raise HTTPException(403, 'Escolha um item do Workspace.')
    parts = path.split('/')
    with fs.directory(parts[:-1]) as fd:
        info = os.stat(parts[-1], dir_fd=fd, follow_symlinks=False)
        if not (stat.S_ISREG(info.st_mode) or stat.S_ISDIR(info.st_mode)):
            raise HTTPException(403, 'Links não podem receber etiquetas.')
    return info


class Change(BaseModel):
    paths: list[str] = Field(min_length=1, max_length=500)
    tags: list[str] = Field(max_length=128)
    mode: Literal['add', 'remove', 'replace'] = 'add'


class Definition(BaseModel):
    name: str
    color: str = Field(pattern='^#[0-9a-fA-F]{6}$')
    previous: str | None = None
    parent: str | None = None
    merge: bool = False


def assign(c, path, names, mode='add'):
    if mode == 'replace':
        c.exec_driver_sql('DELETE FROM links WHERE path=?', (path,))
    for key, name in names:
        if mode == 'remove':
            c.exec_driver_sql('DELETE FROM links WHERE path=? AND id=?', (path,key))
        else:
            c.exec_driver_sql("INSERT OR IGNORE INTO tags VALUES (?,?,'#E67E22')", (key,name))
            c.exec_driver_sql('INSERT OR IGNORE INTO links VALUES (?,?)', (path,key))


def migrate(c, path, info):
    if c.exec_driver_sql('INSERT OR IGNORE INTO seen VALUES (?)', (path,)).rowcount:
        old = fs.tag_data().get(fs.tag_key(path,info), [])
        for name in old:
            try:
                assign(c, path, [normalized(name)])
            except HTTPException:
                continue


@router.post('/etiquetas/aplicar')
def apply(change: Change):
    names = [normalized(t) for t in change.tags]
    with lock, database().begin() as c:
        for path in dict.fromkeys(change.paths):
            migrate(c, path, check(path))
            assign(c, path, names, change.mode)
    return {'ok': True}


@router.post('/etiquetas/definir')
def define(data: Definition):
    key, name = normalized(data.name)
    with lock, database().begin() as c:
        if data.previous:
            old = normalized(data.previous)[0]
            if not c.exec_driver_sql('SELECT 1 FROM tags WHERE id=?',(old,)).first():
                raise HTTPException(404, 'Etiqueta inexistente.')
            if old != key:
                if not data.merge and c.exec_driver_sql('SELECT 1 FROM tags WHERE id=?',(key,)).first():
                    raise HTTPException(409, 'Já existe uma etiqueta com esse nome.')
                c.exec_driver_sql('UPDATE OR REPLACE filters SET tag=? WHERE tag=?',(key,old))
                c.exec_driver_sql('DELETE FROM hierarchy WHERE child=?',(old,))
                c.exec_driver_sql('UPDATE hierarchy SET parent=? WHERE parent=?',(key,old))
                c.exec_driver_sql('INSERT OR IGNORE INTO links SELECT path,? FROM links WHERE id=?',(key,old))
                c.exec_driver_sql('DELETE FROM links WHERE id=?',(old,))
                c.exec_driver_sql('DELETE FROM tags WHERE id=?',(old,))
        elif c.exec_driver_sql('SELECT 1 FROM tags WHERE id=?',(key,)).first():
            raise HTTPException(409,'Etiqueta já cadastrada.')
        c.exec_driver_sql('DELETE FROM hierarchy WHERE child=?',(key,))
        if data.parent:
            parent = normalized(data.parent)[0]
            if not c.exec_driver_sql('SELECT 1 FROM tags WHERE id=?',(parent,)).first():
                raise HTTPException(422,'Categoria inválida.')
            parents = dict(c.exec_driver_sql('SELECT child,parent FROM hierarchy').all())
            cursor = parent
            while cursor:
                if cursor == key:
                    raise HTTPException(409,'Uma etiqueta não pode pertencer a si mesma ou às suas descendentes.')
                cursor = parents.get(cursor)
            c.exec_driver_sql('INSERT INTO hierarchy VALUES (?,?)',(key,parent))
        c.exec_driver_sql('INSERT OR REPLACE INTO tags VALUES (?,?,?)',(key,name,data.color))
    return {'ok': True}


@router.get('/etiquetas')
def catalog():
    with lock, database().connect() as c:
        return [dict(row) for row in c.exec_driver_sql(
            "SELECT tags.name,tags.color,p.name AS parent,count(CASE WHEN path NOT LIKE '.Trash/%' THEN 1 END) AS total FROM tags LEFT JOIN links USING(id) LEFT JOIN hierarchy h ON h.child=tags.id LEFT JOIN tags p ON p.id=h.parent GROUP BY tags.id ORDER BY tags.id"
        ).mappings()]


def decorate(c, rows):
    local = {row['path']:row for row in rows if allowed(row['path'])}
    if not local:
        return rows
    if fs.tag_data():
        seen = set(c.exec_driver_sql('SELECT path FROM seen').scalars())
        for path in local.keys() - seen:
            try:
                migrate(c, path, check(path))
            except HTTPException:
                continue
    for path,row in local.items():
        ext = path.rpartition('.')[2].lower()
        row['tags'] = [ext.upper()] if row['type']=='file' and ext in fs.MODEL_FORMATS else []
        row['tagStyles'] = []
    paths = list(local)
    for i in range(0,len(paths),400):
        batch = tuple(paths[i:i+400])
        sql = 'SELECT path,name,color FROM links JOIN tags USING(id) WHERE path IN ('+','.join('?'*len(batch))+') ORDER BY id'
        for path,name,color in c.exec_driver_sql(sql,batch):
            if name not in local[path]['tags']:
                local[path]['tags'].append(name)
            local[path]['tagStyles'].append(dict(name=name,color=color))
    return rows


@router.get('/etiquetas/buscar')
def search(all_of: str='', any_of: str='', exclude: str='', path: str=''):
    clauses, args = [], []
    for field, kind in [(all_of,'all'),(any_of,'any'),(exclude,'except')]:
        if not field:
            continue
        keys = set(normalized(t)[0] for t in field.split(','))
        if len(keys)>128:
            raise HTTPException(422,'Filtro muito longo.')
        expr = 'sum(id IN ('+','.join('?'*len(keys))+'))'
        clauses.append(expr + ('='+str(len(keys)) if kind=='all' else '>0' if kind=='any' else '=0'))
        args.extend(sorted(keys))
    if not clauses:
        return []
    scope = ' WHERE substr(path, 1, ?) = ?' if path else ''
    prefix = path + '/'
    params = (len(prefix), prefix, *args) if path else tuple(args)
    with lock, database().begin() as c:
        paths = c.exec_driver_sql('SELECT path FROM links'+scope+' GROUP BY path HAVING '+' AND '.join(clauses)+' ORDER BY path',params)
        rows = []
        for path in paths.scalars():
            try:
                check(path)
                rows.append(fs.item(path))
            except HTTPException:
                continue
        return decorate(c, rows)


@router.on_event('startup')
def start_file_index():
    busca.start(fs, database, lock)


@router.post('/busca')
def workspace_search(options: busca.Search):
    if options.path.startswith(('@', 'saci:')) or options.path.split('/', 1)[0] == '.Trash':
        raise HTTPException(422, 'Escolha uma pasta local do Workspace.')
    snapshot = busca.current_folder(fs, options.path)
    with lock:
        engine = database()
        with engine.begin() as c:
            busca.sync_folder(c, options.path, snapshot)
        with engine.begin() as c:
            return busca.search_index(c, options, normalized, decorate)


@router.get('/busca/indice')
def file_index_status():
    with lock, database().connect() as c:
        return busca.status(c)


@router.post('/busca/reindexar', status_code=202)
def reindex_home():
    busca.reindex()
    return {'ok': True}


@router.get('/pastas')
def folder(path: str=''):
    with lock, database().begin() as c:
        return decorate(c, fs.list_folder(path))


@router.get('/item')
def item(path: str=''):
    with lock, database().begin() as c:
        return decorate(c,[fs.item(path)])[0]


@router.post('/tags')
def legacy(change: fs.TagChange):
    if not allowed(change.path):
        return fs.change_tags(change)
    apply(Change(paths=[change.path],tags=change.tags,mode='replace'))
    return {'tags':item(change.path)['tags']}


@router.post('/operacoes')
def operate(op: fs.Operation):
    with lock:
        def trash():
            return {row['path']: '/'.join(filter(None,[row['trashedFrom'],row['name']]))
                    for row in fs.trash_entries()}
        before = trash() if op.action in ('trash','restore') else {}
        result = fs.operate(op)
        busca.dirty.set()
        target = None
        source = op.path
        if op.action == 'trash':
            target = next((key for key,value in trash().items() if key not in before and value==source),None)
        elif op.action == 'restore':
            target = before.get(source)
        elif op.action == 'empty':
            source = '.Trash'
        elif op.action == 'rename':
            target = '/'.join(source.split('/')[:-1]+[op.name])
        elif op.action == 'move':
            target = '/'.join(filter(None,[op.destination,source.split('/')[-1]]))
        elif op.action != 'remove':
            return result
        with database().begin() as c:
            for table in ('links','seen'):
                where = " WHERE path=? OR substr(path,1,?)=?"
                params = (source,len(source)+1,source+'/')
                if not target:
                    c.exec_driver_sql('DELETE FROM '+table+where,params)
                else:
                    c.exec_driver_sql('UPDATE OR REPLACE '+table+' SET path=?||substr(path,?)'+where,
                                      (target,len(source)+1,*params))
        return result


class Collection(BaseModel):
    name: str
    filters: dict[str, Literal['all_of','any_of','exclude']] = Field(max_length=128)
    previous: str | None = None


@router.get('/etiquetas/colecoes')
def collections():
    with lock, database().connect() as c:
        rows = c.exec_driver_sql('SELECT c.name,t.name,f.kind FROM collections c JOIN filters f ON c.id=f.collection JOIN tags t ON t.id=f.tag ORDER BY c.id,t.id')
        result = {}
        for name,tag,kind in rows:
            result.setdefault(name,{})[tag] = kind
        return [dict(name=name,filters=filters) for name,filters in result.items()]


@router.post('/etiquetas/colecoes')
def save_collection(data: Collection):
    key,name = normalized(data.name)
    if not data.filters:
        raise HTTPException(422,'Escolha pelo menos uma etiqueta.')
    with lock, database().begin() as c:
        if data.previous:
            remove_collection(c, normalized(data.previous)[0])
        if c.exec_driver_sql('SELECT 1 FROM collections WHERE id=?',(key,)).first():
            raise HTTPException(409,'Coleção já cadastrada.')
        c.exec_driver_sql('INSERT INTO collections VALUES (?,?)',(key,name))
        for tag,kind in data.filters.items():
            ident=normalized(tag)[0]
            if not c.exec_driver_sql('SELECT 1 FROM tags WHERE id=?',(ident,)).first():
                raise HTTPException(422,'Etiqueta inexistente.')
            c.exec_driver_sql('INSERT INTO filters VALUES (?,?,?)',(key,ident,kind))
    return {'ok':True}


def remove_collection(c,key):
    c.exec_driver_sql('DELETE FROM filters WHERE collection=?',(key,))
    if not c.exec_driver_sql('DELETE FROM collections WHERE id=?',(key,)).rowcount:
        raise HTTPException(404,'Coleção inexistente.')


class Removal(BaseModel):
    name: str
    kind: Literal['tag','collection']


@router.post('/etiquetas/remover')
def remove(data: Removal):
    key=normalized(data.name)[0]
    with lock, database().begin() as c:
        if data.kind=='collection':
            remove_collection(c,key)
        else:
            if c.exec_driver_sql('SELECT 1 FROM filters WHERE tag=?',(key,)).first():
                raise HTTPException(409,'Remova esta etiqueta das coleções antes de excluí-la.')
            c.exec_driver_sql('DELETE FROM hierarchy WHERE child=? OR parent=?',(key,key))
            c.exec_driver_sql('DELETE FROM links WHERE id=?',(key,))
            c.exec_driver_sql('DELETE FROM tags WHERE id=?',(key,))
    return {'ok':True}
