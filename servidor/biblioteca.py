"""Biblioteca local. As faixas são lidas sob a identidade do usuário da sessão."""
import base64
import hashlib
import json
import os
import shutil
import sqlite3
import subprocess
import tempfile
from pathlib import Path

from fastapi import APIRouter, HTTPException, Query, Response
from pydantic import BaseModel, Field

EXTENSIONS = set("mp3 flac ogg oga opus wav m4a aac aif aiff aifc au wma ape ac3 amr mka wv mpc alac".split())
AUDIO = {"mp3": "audio/mpeg", "wav": "audio/wav", "ogg": "audio/ogg", "opus": "audio/ogg", "flac": "audio/flac", "m4a": "audio/mp4", "aac":"audio/aac"}
CHUNK = 512 * 1024


class Playlist(BaseModel):
    nome: str = Field(min_length=1, max_length=120)
    faixas: list[str] = Field(default_factory=list, max_length=20000)


def music_router(workspace, cache):
    router = APIRouter(prefix="/musica")
    root = Path(workspace).resolve() / "Music"
    cache = Path(cache) / "beethoven"

    from .composicao import creation_router
    router.include_router(creation_router(root))

    def source(path):
        candidate = (root / path).resolve()
        if not candidate.is_relative_to(root) or not candidate.is_file() or candidate.suffix.lower()[1:] not in EXTENSIONS:
            raise HTTPException(404, "Faixa indisponível")
        return candidate

    def cache_dir(file):
        info = file.stat()
        key = hashlib.sha256(f"{file}:{info.st_size}:{info.st_mtime_ns}".encode()).hexdigest()
        directory = cache / key
        directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        return directory

    def run(tool, args, timeout):
        try:
            binary = shutil.which(tool, path="/usr/local/bin:/usr/bin:/bin")
            if not binary:
                raise HTTPException(424,"Instale Áudio e vídeo (FFmpeg) nos componentes da Loja.")
            return subprocess.run([binary, *args], stdin=subprocess.DEVNULL, capture_output=True, check=True, timeout=timeout).stdout
        except (OSError, subprocess.SubprocessError) as exc:
            raise HTTPException(422, "Não foi possível processar esta faixa com " + tool) from exc

    @router.get("/faixas")
    def tracks():
        rows = []
        for folder, dirs, files in os.walk(root):
            dirs[:] = sorted(d for d in dirs if not d.startswith('.') and not (Path(folder)/d).is_symlink())
            for name in sorted(files):
                file = Path(folder)/name
                if name.startswith('.') or file.is_symlink() or not file.is_file() or file.suffix.lower()[1:] not in EXTENSIONS:
                    continue
                rows.append(dict(path=file.relative_to(root).as_posix(), title=file.stem, album=file.parent.name if file.parent!=root else "", artist=""))
        return rows

    @router.get("/detalhes")
    def details(path: str):
        file = source(path)
        directory = cache_dir(file)
        result = directory / "metadata.json"
        if result.is_file():
            return json.loads(result.read_text())
        raw = run("ffprobe", ["-v","error","-protocol_whitelist","file,pipe","-show_entries","format=duration:format_tags=title,artist,album:stream_disposition=attached_pic","-of","json",str(file)], 8)
        data = json.loads(raw)
        fmt = data.get("format", {})
        tags = {k.lower(): v for k,v in fmt.get("tags",{}).items()}
        cover = ""
        attached = any(s.get("disposition",{}).get("attached_pic") for s in data.get("streams",[]))
        sidecar = next((file.parent/n for n in ("cover.jpg","folder.jpg","cover.png") if (file.parent/n).is_file() and not (file.parent/n).is_symlink()), None)
        if attached or sidecar:
            try:
                jpeg = run("ffmpeg", ["-v","error","-nostdin","-protocol_whitelist","file,pipe","-i",str(file if attached else sidecar),"-map","0:v:0","-frames:v","1","-vf","scale=240:240:force_original_aspect_ratio=decrease","-f","image2pipe","-c:v","mjpeg","pipe:1"], 5)
                if jpeg: cover = "data:image/jpeg;base64," + base64.b64encode(jpeg).decode()
            except HTTPException:
                pass
        if not cover:
            try:
                jpeg=run("ffmpeg",["-v","error","-nostdin","-protocol_whitelist","file,pipe","-t","20","-i",str(file),"-filter_complex","[0:a:0]showwavespic=s=240x240:colors=0xcb8756","-frames:v","1","-c:v","mjpeg","-f","image2pipe","pipe:1"],7)
                if jpeg: cover="data:image/jpeg;base64,"+base64.b64encode(jpeg).decode()
            except HTTPException:
                pass
        meta = dict(title=tags.get("title") or file.stem, artist=tags.get("artist",""), album=tags.get("album") or (file.parent.name if file.parent!=root else ""), duration=float(fmt.get("duration") or 0), cover=cover)
        recipe=file.parent/'criacao.json'
        if file.name=='faixa.mp3' and recipe.is_file() and not recipe.is_symlink():
            try:
                creation=json.loads(recipe.read_text())
                meta.update(title=creation['titulo'],album=creation.get('album','Criações'),artist=creation.get('artista','Beethoven'),creation=creation['id'])
            except (KeyError,ValueError,OSError):
                pass
        with tempfile.NamedTemporaryFile(dir=directory, mode='w', delete=False) as tmp:
            json.dump(meta,tmp)
        os.replace(tmp.name,result)
        return meta

    @router.get("/audio")
    def audio(path: str, offset: int = Query(0, ge=0)):
        file = source(path)
        mime = AUDIO.get(file.suffix.lower()[1:])
        if not mime:
            directory = cache_dir(file)
            target = directory/"audio.mp3"
            if not target.is_file():
                with tempfile.NamedTemporaryFile(dir=directory, suffix=".mp3", delete=False) as tmp:
                    name=tmp.name
                try:
                    run("ffmpeg", ["-y","-v","error","-nostdin","-protocol_whitelist","file,pipe","-i",str(file),"-map","0:a:0","-vn","-c:a","libmp3lame","-q:a","4",name], 120)
                    os.replace(name,target)
                finally:
                    Path(name).unlink(missing_ok=True)
            file, mime = target, "audio/mpeg"
        size=file.stat().st_size
        if offset>=size: raise HTTPException(416,"Posição fora da faixa")
        with file.open("rb") as handle:
            handle.seek(offset)
            chunk=handle.read(CHUNK)
        return Response(chunk, media_type=mime, headers={"X-Media-Length":str(size),"X-Media-Type":mime})

    def db():
        cache.mkdir(parents=True,exist_ok=True,mode=0o700)
        con=sqlite3.connect(cache/"biblioteca.sqlite")
        con.execute("CREATE TABLE IF NOT EXISTS playlists(id INTEGER PRIMARY KEY, nome TEXT NOT NULL, faixas TEXT NOT NULL)")
        return con

    @router.get("/playlists")
    def lists():
        with db() as con:
            return [dict(id=i,nome=n,faixas=json.loads(f)) for i,n,f in con.execute("SELECT id,nome,faixas FROM playlists ORDER BY id")]

    @router.post("/playlists", status_code=201)
    def create(value: Playlist):
        with db() as con:
            return {"id":con.execute("INSERT INTO playlists(nome,faixas) VALUES(?,?)",(value.nome,json.dumps(value.faixas))).lastrowid}

    @router.put("/playlists/{ident}")
    def update(ident: int,value: Playlist):
        with db() as con:
            if not con.execute("UPDATE playlists SET nome=?,faixas=? WHERE id=?",(value.nome,json.dumps(value.faixas),ident)).rowcount: raise HTTPException(404)
        return {"id":ident}

    @router.delete("/playlists/{ident}")
    def delete(ident: int):
        with db() as con:
            if not con.execute("DELETE FROM playlists WHERE id=?",(ident,)).rowcount: raise HTTPException(404)
        return {"id":ident}
    return router
