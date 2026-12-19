import os
import stat
import base64
from pathlib import Path
from fastapi import APIRouter, HTTPException
from servidor.arquivos import normal_path, directory, MEDIA_MIME

router=APIRouter()
TYPES={**MEDIA_MIME,'.mp2':'audio/mpeg','.oga':'audio/ogg','.m4v':'video/mp4','.ogv':'video/ogg'}

@router.get('/media')
def workspace_media(path: str, offset: int=0):
    names=normal_path(path)
    if not names or any(name.startswith('.') for name in names):
        raise HTTPException(403)
    mime=TYPES.get(Path(names[-1]).suffix.lower(),'')
    if not mime.startswith(('audio/','video/')):
        raise HTTPException(415)
    with directory(names[:-1]) as parent:
        fd=os.open(names[-1],os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=parent)
        try:
            info=os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or not 0<=offset<info.st_size:
                raise HTTPException(416)
            data=os.pread(fd,512*1024,offset)
            return dict(size=info.st_size,mime=mime,revision=f'{info.st_ino}-{info.st_mtime_ns}',
                        data=base64.b64encode(data).decode('ascii'))
        finally:
            os.close(fd)
