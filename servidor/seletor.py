"""Read only, relative to the session Workspace. Never follow links."""
from contextlib import contextmanager
import mimetypes
import os
import stat

from fastapi import APIRouter, HTTPException, Response
from servidor.arquivos import WORKSPACE

picker = APIRouter(prefix="/seletor")
DIR = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW


def visible(name):
    return bool(name) and not name.startswith((".", "@")) and not any(
        ch in "/\\" or ord(ch) < 32 for ch in name)


@contextmanager
def directory(path):
    fd = None
    try:
        fd = os.open(WORKSPACE, DIR)
        for name in path.split("/") if path else ():
            if not visible(name):
                raise HTTPException(403)
            child = os.open(name, DIR, dir_fd=fd)
            os.close(fd)
            fd = child
        yield fd
    except OSError:
        raise HTTPException(404)
    finally:
        if fd is not None:
            os.close(fd)


def regular(info):
    return stat.S_ISREG(info.st_mode) and info.st_nlink == 1


@picker.get("")
def browse(path: str = ""):
    rows = []
    with directory(path) as fd:
        for name in os.listdir(fd):
            if not visible(name):
                continue
            try:
                info = os.stat(name, dir_fd=fd, follow_symlinks=False)
            except OSError:
                continue
            folder = stat.S_ISDIR(info.st_mode)
            if folder or regular(info):
                rows.append(dict(name=name, folder=folder, size=info.st_size,
                                 type=mimetypes.guess_type(name)[0] or "application/octet-stream"))
    return sorted(rows, key=lambda row: (not row["folder"], row["name"].casefold()))


@picker.get("/arquivo")
def read(name: str, size: int, path: str = "", offset: int = 0):
    if not visible(name) or not 0 <= offset <= size:
        raise HTTPException(403)
    with directory(path) as fd:
        if not regular(os.stat(name, dir_fd=fd, follow_symlinks=False)):
            raise HTTPException(403)
        file = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
        try:
            info = os.fstat(file)
            if not regular(info) or info.st_size != size:
                raise HTTPException(409)
            return Response(os.pread(file, 1024 * 1024, offset), media_type="application/octet-stream")
        finally:
            os.close(file)
