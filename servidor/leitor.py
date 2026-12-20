"""Reading state for the active Workspace account on older Tribo releases."""

from contextlib import contextmanager
import json
import os
from pathlib import Path
import pwd
import re
import sqlite3
import time
import unicodedata
from uuid import UUID, uuid4

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

STATE = Path(pwd.getpwuid(os.geteuid()).pw_dir) / '.local/share/tribo'
router = APIRouter(prefix='/leitor')


def fold(value):
    return ''.join(ch for ch in unicodedata.normalize('NFD', value.casefold()) if not unicodedata.combining(ch))


def book_path(value):
    if not value.startswith('Books/') or not value.lower().endswith('.epub') or len(value.split('/')) < 3 or len(value) > 2048 or any(
        not part or part.startswith(('.', '@')) or re.search(r'[\\\x00-\x1f]', part) for part in value.split('/')
    ):
        raise HTTPException(400, 'Selecione um EPUB organizado na biblioteca Livros.')
    return value


def clean_tags(tags):
    clean = []
    for raw in tags:
        tag = raw.strip().lstrip('#')
        if not re.fullmatch(r'[\w-]{1,40}', tag):
            raise HTTPException(422, 'Use letras, números, _ ou - nas hashtags.')
        if all(fold(tag) != fold(existing) for existing in clean):
            clean.append(tag)
    return clean


@contextmanager
def database():
    STATE.mkdir(mode=0o700, parents=True, exist_ok=True)
    file = STATE / 'leitor-epub.sqlite3'
    fd = os.open(file, os.O_CREAT | os.O_NOFOLLOW | os.O_RDWR, 0o600)
    os.close(fd)
    connection = sqlite3.connect(file, timeout=5)
    connection.row_factory = sqlite3.Row
    connection.create_function('fold', 1, fold)
    connection.create_function('has_tag', 2, lambda value, tag: any(fold(item) == tag for item in json.loads(value)))
    try:
        with connection:
            connection.execute("""CREATE TABLE IF NOT EXISTS progress (
                path TEXT PRIMARY KEY, section INTEGER NOT NULL, fraction REAL NOT NULL)""")
            connection.execute("""CREATE TABLE IF NOT EXISTS marks (
                id TEXT PRIMARY KEY, path TEXT NOT NULL, title TEXT NOT NULL, section INTEGER NOT NULL,
                fraction REAL NOT NULL, start INTEGER, end INTEGER, quote TEXT NOT NULL, note TEXT NOT NULL,
                category TEXT NOT NULL, tags TEXT NOT NULL, updated INTEGER NOT NULL)""")
            connection.execute('CREATE INDEX IF NOT EXISTS marks_section ON marks(path, section)')
            connection.execute("""CREATE TABLE IF NOT EXISTS preferences (
                singleton INTEGER PRIMARY KEY CHECK (singleton=1), font INTEGER NOT NULL, theme TEXT NOT NULL)""")
            yield connection
    finally:
        connection.close()


class Progress(BaseModel):
    path: str = Field(max_length=2048)
    section: int = Field(ge=0, le=12000)
    fraction: float = Field(ge=0, le=1)


class Mark(Progress):
    id: UUID | None = None
    title: str = Field(max_length=500)
    start: int | None = Field(default=None, ge=0, le=2097152)
    end: int | None = Field(default=None, ge=0, le=2097152)
    quote: str = Field(default='', max_length=1000)
    note: str = Field(default='', max_length=2000)
    category: str = Field(default='', max_length=80)
    tags: list[str] = Field(default_factory=list, max_length=15)


class Preferences(BaseModel):
    font: int = Field(ge=14, le=38)
    theme: str = Field(pattern='^(light|dark|sepia)$')


@router.get('/progresso')
def progress(path: str):
    path = book_path(path)
    with database() as connection:
        row = connection.execute('SELECT section, fraction FROM progress WHERE path=?', (path,)).fetchone()
        return dict(row) if row else None


@router.post('/progresso')
def record_progress(data: Progress):
    with database() as connection:
        connection.execute('INSERT INTO progress VALUES (?, ?, ?) ON CONFLICT(path) DO UPDATE SET '
                           'section=excluded.section, fraction=excluded.fraction',
                           (book_path(data.path), data.section, data.fraction))
    return {'ok': True}


@router.get('/preferencias')
def preferences():
    with database() as connection:
        row = connection.execute('SELECT font, theme FROM preferences WHERE singleton=1').fetchone()
        return dict(row) if row else {'font': 20, 'theme': 'sepia'}


@router.post('/preferencias')
def record_preferences(data: Preferences):
    with database() as connection:
        connection.execute('INSERT OR REPLACE INTO preferences VALUES (1, ?, ?)', (data.font, data.theme))
    return {'ok': True}


@router.get('/categorias')
def categories():
    with database() as connection:
        return [row['category'] for row in connection.execute(
            "SELECT DISTINCT category FROM marks WHERE category<>'' ORDER BY fold(category)")]


@router.get('/marcadores')
def markers(q: str = Query('', max_length=200), category: str = Query('', max_length=80),
            path: str | None = None, section: int | None = Query(None, ge=0, le=12000),
            offset: int = Query(0, ge=0), limit: int = Query(100, ge=1, le=250)):
    clauses, args = [], []
    if path is not None:
        clauses.append('path=?')
        args.append(book_path(path))
    if section is not None:
        clauses.append('section=?')
        args.append(section)
    if category:
        clauses.append('fold(category)=?')
        args.append(fold(category))
    for token in q.split():
        if token.startswith('#') and len(token) > 1:
            clauses.append('has_tag(tags, ?)')
            args.append(fold(token[1:]))
        else:
            clauses.append("instr(fold(title || ' ' || quote || ' ' || note || ' ' || category || ' ' || tags), ?)>0")
            args.append(fold(token))
    where = ' WHERE ' + ' AND '.join(clauses) if clauses else ''
    with database() as connection:
        rows = connection.execute('SELECT * FROM marks'+where+' ORDER BY updated DESC, id LIMIT ? OFFSET ?',
                                  (*args, limit + 1, offset)).fetchall()
        return {'marks': [dict(row, tags=json.loads(row['tags'])) for row in rows[:limit]], 'more': len(rows)>limit}


@router.post('/marcadores')
def save_marker(data: Mark):
    path = book_path(data.path)
    if (data.start is None) != (data.end is None) or (data.start is not None and data.start >= data.end):
        raise HTTPException(422, 'Seleção de texto inválida.')
    tags = clean_tags(data.tags)
    with database() as connection:
        if data.id:
            ident = str(data.id)
            changed = connection.execute('UPDATE marks SET note=?, category=?, tags=?, updated=? WHERE id=?',
                                         (data.note.strip(), data.category.strip(), json.dumps(tags, ensure_ascii=False),
                                          time.time_ns(), ident))
            if changed.rowcount != 1:
                raise HTTPException(404, 'Marcador inexistente.')
        else:
            ident = str(uuid4())
            connection.execute('INSERT INTO marks VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                               (ident, path, data.title, data.section, data.fraction, data.start, data.end,
                                data.quote, data.note.strip(), data.category.strip(), json.dumps(tags, ensure_ascii=False),
                                time.time_ns()))
    return {'id': ident}


@router.delete('/marcadores/{ident}')
def delete_marker(ident: UUID):
    with database() as connection:
        if connection.execute('DELETE FROM marks WHERE id=?', (str(ident),)).rowcount != 1:
            raise HTTPException(404, 'Marcador inexistente.')
    return {'ok': True}
