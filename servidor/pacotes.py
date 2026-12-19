"""Pacotes locais. Publica o manifesto antes de retirar o arquivo avulso."""
import base64, fcntl, io, json, os, re, secrets, stat, subprocess
from pathlib import Path
from fastapi import HTTPException
from pydantic import BaseModel, Field
from servidor import arquivos as fs
from servidor.miniaturas import router, render, music, videos, images

models={'.glb','.gltf','.obj','.stl','.ply','.fbx','.dae','.3ds','.3mf','.amf','.vtk','.xyz','.pcd','.usdz','.gcode','.wrl','.lwo','.md2','.vox'}
formats={'Books':('livro',{'.epub'}),'Music':('album',music),'Videos':('video',videos),
         'Pictures':('imagem',images),'Models3D':('modelo',models)}
subtitles={'.vtt','.srt','.ass','.ssa'}

class Import(BaseModel):
    path:str
class Cover(Import):
    jpeg:str=Field(max_length=1000000)

def regular(fd,name):
    f=os.fdopen(os.open(name,os.O_RDONLY|os.O_NONBLOCK|os.O_NOFOLLOW,dir_fd=fd),'rb')
    if not stat.S_ISREG(os.fstat(f.fileno()).st_mode):
        f.close()
        raise HTTPException(400,'Arquivo inválido.')
    return f

def atomic(fd,name,data):
    tmp='.saci-'+secrets.token_hex(12)
    with os.fdopen(os.open(tmp,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600,dir_fd=fd),'wb') as out:
        out.write(data)
        out.flush()
        os.fsync(out.fileno())
    os.replace(tmp,name,src_dir_fd=fd,dst_dir_fd=fd)

def read_meta(fd,name):
    with regular(fd,name) as f:
        return json.loads(f.read(2**20))

def audio_tags(f):
    try:
        exe=next(p for p in ['/usr/local/bin/ffprobe','/usr/bin/ffprobe'] if os.path.isfile(p))
        cmd=[exe,'-v','error','-protocol_whitelist','pipe','-show_entries',
             'format_tags=album,album_artist,artist,title,disc,track:stream_tags=album,album_artist,artist,title,disc,track','-of','json','pipe:0']
        obj=json.loads(subprocess.run(cmd,stdin=f,capture_output=True,timeout=5,check=True).stdout)
        return {k.lower():str(v).strip()[:160] for row in obj.get('streams',[])+[obj.get('format',{})] for k,v in row.get('tags',{}).items()}
    except (OSError,StopIteration,ValueError,subprocess.SubprocessError):
        return {}

def number(value):
    m=re.match(r'\d{1,6}',str(value))
    return int(m[0]) if m else 0

def finish(root,name,d,source,target):
    from servidor.etiquetas import database
    a=os.stat(name,dir_fd=root,follow_symlinks=False)
    b=os.stat(name,dir_fd=d,follow_symlinks=False)
    if not stat.S_ISREG(a.st_mode) or not os.path.samestat(a,b):raise HTTPException(409,'Origem alterada.')
    with database().begin() as db:
        for table in ('links','seen'):
            db.exec_driver_sql('UPDATE OR IGNORE '+table+' SET path=? WHERE path=?',(target,source))
    os.unlink(name,dir_fd=root)

def link(src,name,dst):
    fs.vacant(dst,name)
    os.link(name,name,src_dir_fd=src,dst_dir_fd=dst,follow_symlinks=False)

def attach(root,name):
    # Only attach an explicitly imported subtitle to an existing video package.
    candidates=[x for x in os.listdir(root) if name.casefold().startswith(x.casefold()+'.') and not x.startswith('.')]
    for folder in sorted(candidates,key=len,reverse=True):
        if not stat.S_ISDIR(os.stat(folder,dir_fd=root,follow_symlinks=False).st_mode):continue
        with fs.directory(['Videos',folder]) as d:
            if 'video.json' not in os.listdir(d):continue
            meta=read_meta(d,'video.json')
            if Path(meta.get('file','')).stem!=folder:continue
            if 'legendas' not in os.listdir(d):os.mkdir('legendas',0o700,dir_fd=d)
            with fs.directory(['Videos',folder,'legendas']) as sub:
                link(root,name,sub)
                finish(root,name,sub,'Videos/'+name,'Videos/'+folder+'/legendas/'+name)
            return {'folder':'Videos/'+folder}
    return {'pending':True}

@router.post('/pacotes')
def organize(data:Import):
    parts=fs.normal_path(data.path)
    if len(parts)!=2 or parts[0] not in formats or parts[1].startswith('.'):raise HTTPException(400)
    library,name=parts
    stem,ext=os.path.splitext(name)
    ext=ext.lower()
    kind,extensions=formats[library]
    with fs.directory([library]) as root:
        fcntl.flock(root,fcntl.LOCK_EX)
        if not stat.S_ISREG(os.stat(name,dir_fd=root,follow_symlinks=False).st_mode):return {}
        if library=='Videos' and ext in subtitles:return attach(root,name)
        if ext not in extensions:return {}
        tags={}
        if library=='Music':
            with regular(root,name) as f:tags=audio_tags(f)
        seq=re.search(r'[ _-]+(\d{1,3})$',stem) if library=='Music' else None
        title=tags.get('album') or (stem[:seq.start()] if seq else stem)
        folder=re.sub(r'[/\x00-\x1f]','-',title).strip(' .') or 'Sem título'
        folder=folder.encode()[:220].decode(errors='ignore')
        manifest=kind+'.json'
        if name in {manifest,'capa.jpg'} and library!='Pictures':raise HTTPException(409)
        if folder not in os.listdir(root):os.mkdir(folder,0o700,dir_fd=root)
        with fs.directory([library,folder]) as d:
            files=os.listdir(d)
            meta={'title':title,'file':name}
            art='capa.jpg' if name!='capa.jpg' else 'miniatura.jpg'
            if files:
                if library!='Music' or manifest not in files:raise HTTPException(409,'Pacote já existente. Arquivo avulso preservado.')
                meta=read_meta(d,manifest)
                if meta.get('title')!=title or not isinstance(meta.get('tracks'),list):raise HTTPException(409)
                if tags.get('album_artist') and meta.get('artist') not in ('',None,tags['album_artist']):raise HTTPException(409,'Álbum de outro artista.')
            if library=='Music':
                meta.pop('file',None)
                meta.setdefault('artist',tags.get('album_artist') or tags.get('artist',''))
                tracks=meta.setdefault('tracks',[])
                tracks.append(dict(file=name,title=tags.get('title') or stem,disc=number(tags.get('disc')) or 1,
                                   number=number(tags.get('track')) or (int(seq[1]) if seq else 0)))
                tracks.sort(key=lambda x:(number(x.get('disc')) or 1,number(x.get('number')) or 999999,x['file']))
            picture=b''
            if library!='Models3D' and art not in files:
                try:
                    with regular(root,name) as f:picture=render(f,ext)
                except Exception:pass
            link(root,name,d)
            try:
                if picture:
                    atomic(d,art,picture)
                    meta['cover']=art
                atomic(d,manifest,json.dumps(meta,ensure_ascii=False,indent=2).encode())
            except Exception:
                os.unlink(name,dir_fd=d)
                raise
            finish(root,name,d,data.path,library+'/'+folder+'/'+name)
            return {'folder':library+'/'+folder,'model':library=='Models3D','file':name}

def validate_model(path):
    p=fs.normal_path(path)
    if len(p)!=3 or p[0]!='Models3D' or any(x.startswith('.') for x in p) or Path(p[2]).suffix.lower() not in models:raise HTTPException(400)
    return p

@router.get('/pacotes/modelo')
def model(path:str,offset:int=0):
    p=validate_model(path)
    with fs.directory(p[:-1]) as d, regular(d,p[-1]) as f:
        size=os.fstat(f.fileno()).st_size
        if not 0<=offset<size<=128*1024*1024:raise HTTPException(413,'Prévia limitada a 128 MiB.')
        f.seek(offset)
        return dict(size=size,chunk=base64.b64encode(f.read(1024*1024)).decode())

@router.post('/pacotes/capa')
def save_cover(data:Cover):
    from PIL import Image
    p=validate_model(data.path)
    with fs.directory(p[:-1]) as d:
        fcntl.flock(d,fcntl.LOCK_EX)
        meta=read_meta(d,'modelo.json')
        if meta.get('file')!=p[-1]:raise HTTPException(409)
        with Image.open(io.BytesIO(base64.b64decode(data.jpeg,validate=True)),formats=['JPEG']) as im:
            if max(im.size)>1200:raise HTTPException(400)
            out=io.BytesIO()
            im.save(out,'JPEG',quality=94)
        atomic(d,'capa.jpg',out.getvalue())
        meta['cover']='capa.jpg'
        atomic(d,'modelo.json',json.dumps(meta,ensure_ascii=False,indent=2).encode())
    return {'ok':True}
