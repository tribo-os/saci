"""Preferência de animação do Dock para a conta ativa."""

from contextlib import closing, contextmanager
from pathlib import Path
import os
import pwd
import sqlite3

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

router = APIRouter(prefix='/desktop-dock/intro')
ACTIVE = Path('/var/run/tribo-session-active')
ACCOUNT = Path('/etc/saci-session-user')
USER = pwd.getpwuid(os.geteuid())
DATABASE = Path(USER.pw_dir)/'.local/share/tribo/desktop-dock.sqlite3'


class Intro(BaseModel):
    enabled: bool


def desktop_only(request):
    if request.headers.get('origin') != 'http://127.0.0.1:8000':
        raise HTTPException(403, 'Abra Configurações no desktop local.')


@contextmanager
def state():
    DATABASE.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.close(os.open(DATABASE, os.O_CREAT | os.O_NOFOLLOW | os.O_RDWR, 0o600))
    with closing(sqlite3.connect(DATABASE, timeout=3)) as connection, connection:
        connection.execute('CREATE TABLE IF NOT EXISTS intro (id INTEGER PRIMARY KEY, enabled INTEGER NOT NULL, shown TEXT)')
        connection.execute('INSERT OR IGNORE INTO intro VALUES (1,0,NULL)')
        yield connection


@router.get('')
def get_intro():
    with state() as connection:
        return {'enabled': bool(connection.execute('SELECT enabled FROM intro WHERE id=1').fetchone()[0])}


@router.post('')
def set_intro(preference: Intro, request: Request):
    desktop_only(request)
    with state() as connection:
        connection.execute('UPDATE intro SET enabled=? WHERE id=1', (int(preference.enabled),))
    return {'enabled': preference.enabled}


@router.post('/start')
def start_intro(request: Request):
    desktop_only(request)
    try:
        marker = ACTIVE.stat()
        if ACCOUNT.read_text().strip() != USER.pw_name:
            return {'play': False}
    except OSError:
        return {'play': False}
    # The session marker survives browser reloads and screen lock.
    session = f'{marker.st_ino}:{marker.st_mtime_ns}'
    with state() as connection:
        result = connection.execute(
            'UPDATE intro SET shown=? WHERE id=1 AND enabled=1 AND (shown IS NULL OR shown<>?)',
            (session,session))
        return {'play': result.rowcount == 1}
