"""Read-only picker for the local Workspace and registered remote connections."""
from contextlib import contextmanager
import mimetypes
import os
import stat

from fastapi import APIRouter, HTTPException, Response
from servidor import remotos
from servidor.arquivos import WORKSPACE

picker = APIRouter(prefix="/seletor")
DIR = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
CHUNK_SIZE = 1024 * 1024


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
def browse(path: str = "", include_remote: bool = False):
    if include_remote and path == "@remote":
        return [dict(name=row["name"], path="@remote/" + row["id"], folder=True,
                     size=0, type="", connected=row["connected"])
                for row in remotos.public_connections()]
    if include_remote and path.startswith("@remote/"):
        check_remote_path(path)
        return [dict(name=row["name"], path=row["path"], folder=row["type"] == "dir",
                     size=row["size"], type=mimetypes.guess_type(row["name"])[0] or "application/octet-stream")
                for row in remotos.folder(path) if visible(row["name"])]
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
    rows.sort(key=lambda row: (not row["folder"], row["name"].casefold()))
    if include_remote and not path:
        rows.insert(0, dict(name="Discos remotos", path="@remote", folder=True, size=0, type=""))
    return rows


def check_remote_path(path):
    if not all(visible(part) for part in path.split("/")[1:]):
        raise HTTPException(403)


@picker.get("/arquivo")
def read(name: str, size: int, path: str = "", offset: int = 0, include_remote: bool = False):
    if not visible(name) or not 0 <= offset <= size:
        raise HTTPException(403)
    if include_remote and path.startswith("@remote/"):
        check_remote_path(path)
        data = remotos.read_chunk(path + "/" + name, size, offset, CHUNK_SIZE)
        return Response(data, media_type="application/octet-stream")
    with directory(path) as fd:
        if not regular(os.stat(name, dir_fd=fd, follow_symlinks=False)):
            raise HTTPException(403)
        file = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
        try:
            info = os.fstat(file)
            if not regular(info) or info.st_size != size:
                raise HTTPException(409)
            return Response(os.pread(file, CHUNK_SIZE, offset), media_type="application/octet-stream")
        finally:
            os.close(file)
