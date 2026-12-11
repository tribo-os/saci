"""ComfyUI jobs and the recording's original settings, stored in the user's Music folder."""
import shutil
import base64
import hashlib
import re
import json
import os
import pwd
import secrets
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from uuid import UUID, uuid4

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

class Upload(BaseModel):
    id: str = ''
    nome: str = Field(min_length=1,max_length=200)
    total: int = Field(gt=0,le=2**30)
    offset: int = Field(ge=0)
    dados: str = Field(max_length=700000)

class Composition(BaseModel):
    titulo: str = Field(min_length=1, max_length=100)
    album: str = Field(default='Criações', min_length=1, max_length=100)
    artista: str = Field(default='Beethoven', min_length=1, max_length=100)
    capa: str = Field(default='', max_length=620000)
    referencia: str = Field(default="",max_length=400)
    entrada: float = Field(default=0,ge=0,le=899)
    ganho: int = Field(default=100,ge=10,le=150)
    idioma: str = Field(default='',pattern='^(|pt|en|es)$')
    vocal: str = Field(default="auto",pattern="^(auto|masculina|feminina)$")
    instrumental: bool = False
    temperatura: float = Field(default=1.25,ge=0.01,le=5)
    top_p: float = Field(default=.95,ge=.01,le=1)
    top_k: int = Field(default=100,ge=1,le=1024)
    etapas: int = Field(default=32,ge=1,le=64)
    rascunho: bool = False
    estilo: str = Field(min_length=1, max_length=1600)
    letra: str = Field(default='', max_length=6000)
    segundos: int = Field(default=180, ge=5, le=900)
    seed: int | None = Field(default=None, ge=0, le=2147483647)

def endpoint():
    config=Path('/usr/local/etc/tribo-comfyui.url')
    return (config.read_text().strip() if config.exists() else 'http://127.0.0.1:8188').rstrip('/')

class ComfyServer(BaseModel):
    url: str = Field(min_length=1,max_length=2048)


def server_url(raw):
    try:
        url=urllib.parse.urlsplit(raw.strip())
        port=url.port
        if (url.scheme not in ('http','https') or not url.hostname or url.username is not None
                or url.password is not None or url.query or url.fragment or any(c.isspace() for c in raw.strip())):
            raise ValueError()
    except ValueError:
        raise HTTPException(422,'Informe um endereço HTTP ou HTTPS válido.')
    return url.geturl().rstrip('/')


def call(path, payload=None, server=None):
    body=None if payload is None else json.dumps(payload).encode()
    req=urllib.request.Request((server or endpoint())+path,data=body,headers={'Content-Type':'application/json'})
    return urllib.request.urlopen(req,timeout=10)

def save(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent,delete=False) as tmp:
        tmp.write(json.dumps(data,ensure_ascii=False,indent=2).encode())
    os.replace(tmp.name,path)

def creation_router(music):
    routes=APIRouter()
    mutex=threading.Lock()
    config=Path(pwd.getpwuid(os.getuid()).pw_dir)/'.config'/'tribo'/'beethoven'/'servidor.json'

    def current_server():
        return server_url(json.loads(config.read_text())['url']) if config.is_file() else endpoint()

    @routes.get('/perfil')
    def music_profile():
        account=pwd.getpwuid(os.getuid())
        photo=None
        for path in (Path(account.pw_dir)/'.face',Path('/var/lib/AccountsService/icons')/account.pw_name):
            if path.is_symlink() or not path.is_file():continue
            with path.open('rb') as stream:raw=stream.read(2_000_001)
            if len(raw)>2_000_000:continue
            mime='image/png' if raw.startswith(b'\x89PNG\r\n\x1a\n') else 'image/jpeg' if raw.startswith(b'\xff\xd8\xff') else None
            if mime:
                photo='data:'+mime+';base64,'+base64.b64encode(raw).decode()
                break
        return {'nome':account.pw_gecos.split(',')[0] or account.pw_name,'usuario':account.pw_name,'foto':photo}

    @routes.get('/servidor')
    def get_server():
        return {'url':current_server()}

    @routes.post('/servidor')
    def set_server(value: ComfyServer):
        url=server_url(value.url)
        try:
            with call('/object_info/YuE2GenerateMusic',server=url) as stream:
                info=json.loads(stream.read(1000000))
            if not isinstance(info,dict) or 'YuE2GenerateMusic' not in info:
                raise ValueError()
        except (ValueError,OSError):
            raise HTTPException(422,'Não foi possível confirmar o YuE2 nesse servidor.')
        config.parent.mkdir(parents=True,exist_ok=True,mode=0o700)
        save(config,{'url':url})
        return {'url':url}

    def checked(path):
        if path.resolve()!=path or not path.is_relative_to(music):
            raise HTTPException(409,'Pasta de criação indisponível')
        return path

    def label(text):
        return re.sub(r'[^\w -]+',' ',text).strip()[:65] or 'Sem título'

    def folder(job):
        index=checked(music/'Beethoven'/'.indice'/str(job))
        if index.is_file():
            return checked(music/index.read_text())
        return checked(music/'Beethoven'/str(job))

    @routes.post('/importar')
    def upload(value: Upload):
        import base64
        from .biblioteca import EXTENSIONS
        name=Path(value.nome)
        if name.name!=value.nome or name.name.startswith('.') or name.suffix.lower()[1:] not in EXTENSIONS:
            raise HTTPException(422,'Formato de áudio inválido')
        try:
            ident=UUID(value.id) if value.id else uuid4()
            block=base64.b64decode(value.dados,validate=True)
        except ValueError as exc:raise HTTPException(422,'Bloco inválido') from exc
        if not block or value.offset+len(block)>value.total:raise HTTPException(422,'Tamanho inválido')
        dst=music/'Importadas'/str(ident)
        if dst.resolve()!=dst:raise HTTPException(409,'Pasta inválida')
        with mutex:
            temp=dst/'.parcial'
            if not value.id:
                if value.offset:raise HTTPException(409,'Primeiro bloco ausente')
                dst.mkdir(parents=True)
            elif not temp.is_file() or temp.is_symlink() or temp.stat().st_size!=value.offset:
                raise HTTPException(409,'Importação interrompida')
            with temp.open('ab') as out:out.write(block)
            if value.offset+len(block)==value.total:os.replace(temp,dst/name)
        return {'id':str(ident)}

    @routes.post('/criacoes')
    def create(value: Composition):
        if value.referencia and value.entrada>=value.segundos:
            raise HTTPException(422,"A entrada da voz deve ficar dentro da duração da música")
        if value.referencia:
            parts=Path(value.referencia).parts
            if len(parts)!=3 or parts[0]!='Importadas' or not checked(music/value.referencia).is_file():
                raise HTTPException(422,'Gravação vocal indisponível')
            from .biblioteca import EXTENSIONS
            if Path(parts[2]).suffix.lower()[1:] not in EXTENSIONS:
                raise HTTPException(422,'Formato de áudio inválido')
        job=uuid4()
        album_key=hashlib.sha256((value.artista.casefold()+'\0'+value.album.casefold()).encode()).hexdigest()[:8]
        album_dir=checked(music/'Beethoven'/(label(value.artista)+' - '+label(value.album)+' '+album_key))
        dst=checked(album_dir/(label(value.titulo)+' '+str(job)[:8]))
        cover=None
        if value.capa:
            try:
                cover=base64.b64decode(value.capa,validate=True)
                if not cover.startswith(bytes.fromhex('ffd8ff')) or not cover.endswith(bytes.fromhex('ffd9')):raise ValueError()
            except ValueError as exc:raise HTTPException(422,'Capa JPEG inválida') from exc
        graph=json.loads(Path(__file__).with_name('yue2.json').read_text())
        recipe=value.model_dump()
        recipe.pop('capa',None)
        recipe.pop('rascunho',None)
        recipe['seed']=value.seed if value.seed is not None else secrets.randbelow(2147483648)
        graph['53']['inputs']['seed']=recipe['seed']
        graph['54']['inputs']['value']=('Instrumental accompaniment, no vocals. ' if value.referencia or value.instrumental else '')+value.estilo
        if value.idioma and not (value.instrumental or value.referencia):
            if value.vocal != 'auto':
                graph['54']['inputs']['value'] += ', '+{'masculina':'male solo singing voice','feminina':'female solo singing voice'}[value.vocal]
            graph['54']['inputs']['value']+=', vocals in '+{'pt':'Brazilian Portuguese','en':'English','es':'Spanish'}[value.idioma]
        graph['55']['inputs']['value']='' if value.referencia or value.instrumental else value.letra
        graph['46']['inputs'].update(temperature=value.temperatura,top_p=value.top_p,top_k=value.top_k)
        graph['50']['inputs']['steps']=value.etapas
        graph['46']['inputs']['max_duration']=value.segundos
        graph['42']['inputs']['max_abc_tokens']=min(8192,max(128,value.segundos*12))
        graph['10']['inputs']['filename_prefix']='audio/Beethoven/'+str(job)
        dst.mkdir(parents=True)
        album_cover=checked(album_dir/'cover.jpg')
        if cover:
            try:
                with album_cover.open('xb') as out:out.write(cover)
            except FileExistsError:pass
        if album_cover.exists():
            shutil.copyfile(album_cover,checked(dst/'cover.jpg'))
        index=checked(music/'Beethoven'/'.indice'/str(job))
        index.parent.mkdir(exist_ok=True)
        index.write_text(str(dst.relative_to(music)))
        recipe.update(id=str(job),modelo=graph['41']['inputs']['ckpt_name'],workflow=graph,status='rascunho')
        save(dst/'criacao.json',recipe)
        if value.rascunho:return {'id':str(job)}
        return process(job)

    @routes.post('/criacoes/{job}/processar')
    def process(job: UUID):
        dst=folder(job)
        file=checked(dst/'criacao.json')
        if not file.is_file():raise HTTPException(404,'Criação não encontrada')
        with mutex:
            recipe=json.loads(file.read_text())
            if recipe['status'] not in ('rascunho','falhou'):return {'id':str(job)}
            recipe['servidor']=current_server()
            recipe['status']='enviando'
            save(file,recipe)
        graph=recipe['workflow']
        try:
            with call('/prompt',{'prompt':graph},recipe['servidor']) as response:
                recipe['prompt_id']=json.load(response)['prompt_id']
            recipe['status']='na fila'
        except (OSError,ValueError,KeyError) as exc:
            recipe['status']='falhou'
            save(dst/'criacao.json',recipe)
            raise HTTPException(502,'ComfyUI indisponível ou workflow recusado') from exc
        save(dst/'criacao.json',recipe)
        def finish_job():
            for attempt in range(3600):
                time.sleep(3)
                try:
                    if inspect(job)['status']!='na fila':return
                except HTTPException:
                    if attempt>100:return
        threading.Thread(target=finish_job,daemon=True).start()
        return {'id':str(job)}

    @routes.get('/criacoes/{job}')
    def inspect(job: UUID):
        dst=folder(job)
        file=dst/'criacao.json'
        if not file.is_file() or file.is_symlink():raise HTTPException(404,'Criação não encontrada')
        with mutex:
            recipe=json.loads(file.read_text())
            if recipe['status']=='na fila':
                try:
                    ident=recipe['prompt_id']
                    with call('/history/'+ident,server=recipe.get('servidor')) as response: result=json.load(response).get(ident,{})
                    if result.get('status',{}).get('status_str')=='error':
                        recipe['status']='falhou'
                    elif result.get('status',{}).get('completed'):
                        audio=result['outputs']['10']['audio'][0]
                        if audio.get('type')!='output':raise ValueError('tipo')
                        params={k:audio[k] for k in ('filename','subfolder','type')}
                        with call('/view?'+urllib.parse.urlencode(params),server=recipe.get('servidor')) as stream:
                            with tempfile.NamedTemporaryFile(dir=dst,delete=False) as temp:
                                try:
                                    shutil.copyfileobj(stream,temp)
                                except BaseException:
                                    Path(temp.name).unlink(missing_ok=True)
                                    raise
                        if recipe.get('referencia'):
                            mixed=dst/'.mix.mp3'
                            try:
                                voice=checked(music/recipe['referencia'])
                                subprocess.run([shutil.which('ffmpeg',path='/usr/local/bin:/usr/bin:/bin') or 'ffmpeg','-nostdin','-v','error','-y','-protocol_whitelist','file,pipe','-i',temp.name,
                                    '-protocol_whitelist','file,pipe','-i',str(voice),'-filter_complex',
                                    f"[1:a]volume={recipe['ganho']/100},adelay={round(recipe.get('entrada',0)*1000)}:all=1[voz];[0:a][voz]amix=inputs=2:duration=first:weights=0.7 1[mix]",
                                    '-map','[mix]','-c:a','libmp3lame','-q:a','2',str(mixed)],check=True,timeout=120)
                                os.replace(mixed,dst/'faixa.mp3')
                            except (OSError,subprocess.SubprocessError):
                                recipe['status']='falhou'
                                save(file,recipe)
                                raise HTTPException(422,'Não foi possível mixar a gravação')
                            finally:
                                Path(temp.name).unlink(missing_ok=True)
                                mixed.unlink(missing_ok=True)
                        else:
                            os.replace(temp.name,dst/'faixa.mp3')
                        recipe['status']='concluída'
                        recipe['path']=(dst/'faixa.mp3').relative_to(music).as_posix()
                    if recipe['status']!='na fila':save(file,recipe)
                except (OSError,KeyError,ValueError,IndexError) as exc:
                    raise HTTPException(502,'Não foi possível obter o resultado do ComfyUI') from exc
        response={k:v for k,v in recipe.items() if k!='workflow'}
        if recipe['status']=='na fila':
            response['fase']='Aguardando o YuE2'
            try:
                with call('/queue',server=recipe.get('servidor')) as stream: queue=json.load(stream)
                if any(row[1]==ident for row in queue.get('queue_running',[])):
                    response['fase']='Gerando áudio no YuE2'
                else:
                    for position,row in enumerate(queue.get('queue_pending',[]),1):
                        if row[1]==ident:
                            response['fase']=f'Na fila · posição {position}'
                            break
            except (OSError,ValueError,IndexError):
                response['fase']='Consultando o estado do YuE2'
        return response

    @routes.get('/criacoes')
    def list_jobs():
        base=music/'Beethoven'
        if base.resolve()!=base or not base.is_dir():return []
        rows=[]
        for file in (*base.glob('*/criacao.json'),*base.glob('*/*/criacao.json')):
            if file.resolve()!=file:continue
            try:
                data=json.loads(file.read_text())
                UUID(data['id'])
                rows.append({k:data[k] for k in ('id','titulo','status')})
            except (OSError,ValueError,KeyError):continue
        return rows
    return routes
