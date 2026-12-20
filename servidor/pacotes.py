"""Pacotes locais. Publica o manifesto antes de retirar o arquivo avulso."""
import base64, fcntl, io, json, os, re, secrets, stat, subprocess
from pathlib import Path
from textwrap import wrap
from xml.etree.ElementTree import ParseError
from zipfile import BadZipFile, ZipFile
from fastapi import HTTPException
from pydantic import BaseModel, Field
from servidor import arquivos as fs, epub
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
    a=os.stat(name,dir_fd=root,follow_symlinks=False)
    b=os.stat(name,dir_fd=d,follow_symlinks=False)
    if not stat.S_ISREG(a.st_mode) or not os.path.samestat(a,b):raise HTTPException(409,'Origem alterada.')
    retarget_metadata(source,target)
    os.unlink(name,dir_fd=root)

def retarget_metadata(source,target):
    from servidor.etiquetas import database
    with database().begin() as db:
        for table in ('links','seen'):
            db.exec_driver_sql('UPDATE OR IGNORE '+table+' SET path=? WHERE path=?',(target,source))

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

def book_metadata(file, name, size):
    try:
        with ZipFile(file) as archive:
            if epub.read_member(archive, 'mimetype', 64) != b'application/epub+zip':
                raise ValueError()
            _, package = epub.package(archive)
        info = package.find('./{*}metadata')
        title, author = (info.findtext('{*}title', ''), info.findtext('{*}creator', '')) if info is not None else ('', '')
    except (BadZipFile, KeyError, ValueError, RuntimeError, ParseError, NotImplementedError) as error:
        raise HTTPException(422, 'Não foi possível validar o EPUB.') from error
    return dict(title=title.strip()[:500] or Path(name).stem, author=author.strip()[:500],
                file=name, mime='application/epub+zip', size=size, cover='capa.jpg')


def default_book_cover(title, author):
    from PIL import Image, ImageDraw, ImageFont
    image = Image.new('RGB', (400, 600), '#263731')
    draw = ImageDraw.Draw(image)
    draw.rectangle((24, 24, 376, 576), outline='#c7a76e', width=2)
    text = title.encode('ascii', 'replace').decode()
    credit = author.encode('ascii', 'replace').decode()
    try:
        title_font = ImageFont.load_default(size=28)
        author_font = ImageFont.load_default(size=16)
    except TypeError:
        title_font = author_font = ImageFont.load_default()
    draw.multiline_text((44, 160), chr(10).join(wrap(text, width=20)[:8]), fill='#fff2d9', font=title_font, spacing=8)
    draw.multiline_text((44, 480), chr(10).join(wrap(credit, width=34)[:3]), fill='#c7a76e', font=author_font)
    result = io.BytesIO()
    image.save(result, 'JPEG', quality=86)
    return result.getvalue()


@router.post('/pacotes/leitura')
def organize_book(data: Import):
    parts = fs.normal_path(data.path)
    if len(parts) < 2 or any(part.startswith(('.', '@')) for part in parts) or Path(parts[-1]).suffix.lower() != '.epub':
        raise HTTPException(400, 'Selecione um EPUB local do Workspace.')
    name = parts[-1]
    with fs.directory(parts[:-1]) as source, fs.directory(['Books']) as library:
        fcntl.flock(library, fcntl.LOCK_EX)
        info = os.stat(name, dir_fd=source, follow_symlinks=False)
        if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= 64 * 1024 * 1024:
            raise HTTPException(422, 'Selecione um EPUB regular de até 64 MiB.')
        if parts[0] == 'Books' and len(parts) > 2:
            try:
                if read_meta(source, 'livro.json').get('file') == name:
                    return {'folder':'/'.join(parts[:-1]), 'file':name}
            except (OSError, ValueError, AttributeError, HTTPException):
                pass
        with regular(source, name) as file:
            meta = book_metadata(file, name, info.st_size)
            file.seek(0)
            try:
                cover = render(file, '.epub')
            except (ValueError, OSError, RuntimeError, BadZipFile, NotImplementedError):
                cover = default_book_cover(meta['title'], meta['author'])

        stem = re.sub(r'[/\\\x00-\x1f]', '-', meta['title']).strip(' .@') or 'Livro'
        stem = stem.encode()[:210].decode(errors='ignore')
        taken = set(os.listdir(library))
        folder = stem
        suffix = 2
        while folder in taken:
            folder = f'{stem} ({suffix})'
            suffix += 1
        stage = '.saci-livro-' + secrets.token_hex(12)
        os.mkdir(stage, 0o700, dir_fd=library)
        try:
            with fs.directory(['Books', stage]) as dest:
                fs.copy_item(source, name, dest, name)
                atomic(dest, 'capa.jpg', cover)
                atomic(dest, 'livro.json', json.dumps(meta, ensure_ascii=False, indent=2).encode())
                current = os.stat(name, dir_fd=source, follow_symlinks=False)
                if not os.path.samestat(info, current) or (info.st_size, info.st_mtime_ns) != (current.st_size, current.st_mtime_ns):
                    raise HTTPException(409, 'O EPUB foi alterado durante a organização. Tente novamente.')
                fs.vacant(library, folder)
                os.rename(stage, folder, src_dir_fd=library, dst_dir_fd=library)
        except Exception:
            try:
                fs.erase(library, stage)
            except FileNotFoundError:
                pass
            raise

        result = {'folder':'Books/'+folder, 'file':name}
        try:
            retarget_metadata(data.path, result['folder']+'/'+name)
            os.unlink(name, dir_fd=source)
        except Exception:
            result['warning'] = 'O livro foi organizado. O arquivo original foi preservado.'
        return result


@router.post('/pacotes')
def organize(data:Import):
    parts=fs.normal_path(data.path)
    if len(parts)!=2 or parts[0] not in formats or parts[1].startswith('.'):raise HTTPException(400)
    library,name=parts
    stem,ext=os.path.splitext(name)
    ext=ext.lower()
    kind,extensions=formats[library]
    if library=='Books' and ext=='.epub':return organize_book(data)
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
