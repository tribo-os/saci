"""Miniaturas privadas da conta, geradas sob demanda e invalidadas por revisão."""
import io
import os
import stat
import subprocess
import tempfile
import zipfile
from pathlib import Path
from fastapi import APIRouter, HTTPException, Response
from servidor import arquivos as fs

router=APIRouter(tags=['Workspace · Galeria'])
images={'.jpg','.jpeg','.png','.webp','.gif','.bmp','.avif','.tiff','.tif'}
music={'.mp3','.m4a','.flac','.ogg','.opus','.wav','.aac'}
videos={'.mp4','.mov','.mkv','.webm','.avi','.m4v','.ogv'}


def cover(book):
    with zipfile.ZipFile(book) as z:
        files=[i for i in z.infolist() if Path(i.filename).suffix.lower() in images and i.file_size<=12*1024*1024]
        if not files:
            raise ValueError()
        # Prefer the OPF cover even when an illustration comes first in the ZIP.
        from xml.etree import ElementTree as ET
        from urllib.parse import unquote
        import posixpath
        try:
            def xml(name):
                if z.getinfo(name).file_size>1024*1024:raise ValueError()
                data=z.read(name)
                if b'<!ENTITY' in data.upper():raise ValueError()
                return ET.fromstring(data)
            opf=xml('META-INF/container.xml').find('.//{*}rootfile').attrib['full-path']
            package=xml(opf)
            key=next((m.get('content') for m in package.iterfind('.//{*}meta') if m.get('name')=='cover'),None)
            for item in package.iterfind('.//{*}item'):
                if 'cover-image' in item.get('properties','').split() or (key and item.get('id')==key):
                    path=posixpath.normpath(posixpath.join(posixpath.dirname(opf),unquote(item.attrib['href'])))
                    if z.getinfo(path) in files:return io.BytesIO(z.read(path))
        except (KeyError,ValueError,AttributeError,ET.ParseError):
            pass
        files.sort(key=lambda i: not any(w in Path(i.filename).stem.lower() for w in ('cover','capa','portada')))
        return io.BytesIO(z.read(files[0]))


def render(file,ext):
    from PIL import Image,ImageOps
    if ext in music|videos:
        exe=next((p for p in ['/usr/local/bin/ffmpeg','/usr/bin/ffmpeg'] if os.path.isfile(p)),None)
        if not exe:
            raise ValueError()
        params=[exe,'-nostdin','-loglevel','error','-protocol_whitelist','pipe','-threads','1','-i','pipe:0']
        if ext in videos:
            params+=['-ss','0.3']
        params+=['-map','0:v:0','-frames:v','1','-vf','scale=640:640:force_original_aspect_ratio=decrease','-threads','1','-f','image2pipe','-vcodec','mjpeg','pipe:1']
        return subprocess.run(params,stdin=file,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=7,check=True).stdout
    source=cover(file) if ext=='.epub' else file
    with Image.open(source,formats=['JPEG','PNG','WEBP','GIF','BMP','TIFF','AVIF'] if 'AVIF' in Image.registered_extensions().values() else ['JPEG','PNG','WEBP','GIF','BMP','TIFF']) as img:
        if img.width*img.height>50000000:
            raise ValueError()
        img.thumbnail((640,640))
        buf=io.BytesIO()
        ImageOps.exif_transpose(img).convert('RGB').save(buf,'JPEG',quality=86)
        return buf.getvalue()


@router.get('/miniatura')
def thumbnail(path:str):
    names=fs.normal_path(path)
    if not names or names[0] not in fs.FOLDERS or any(n.startswith('.') for n in names):
        raise HTTPException(403)
    ext=Path(names[-1]).suffix.lower()
    if ext not in images|music|videos|{'.epub'}:
        raise HTTPException(415)
    with fs.directory(names[:-1]) as folder:
        with os.fdopen(os.open(names[-1],os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=folder),'rb') as file:
            info=os.fstat(file.fileno())
            if not stat.S_ISREG(info.st_mode):
                raise HTTPException(403)
            cache=fs.media_cache(info)/'galeria.jpg'
            if cache.exists():
                data=cache.read_bytes()
            else:
                try:
                    data=render(file,ext)
                except (ValueError,RuntimeError,ImportError,subprocess.SubprocessError,zipfile.BadZipFile,OSError):
                    data=b''
                cache.parent.mkdir(parents=True,exist_ok=True,mode=0o700)
                if data:
                    with tempfile.NamedTemporaryFile(dir=cache.parent,delete=False) as tmp:
                        tmp.write(data)
                    os.replace(tmp.name,cache)
            return Response(data,media_type='image/jpeg',status_code=200 if data else 204,
                            headers={'Cache-Control':'private, no-store'})

from servidor import pacotes  # Register routes on the private gallery router.
