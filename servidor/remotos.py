"""User-scoped remote file access through rclone. No shell; writes require explicit permission and confirmation."""
from __future__ import annotations
import base64
import json
import os
import pwd
import re
import subprocess
import tempfile
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, SecretStr
from servidor import busca, sftp_session, ssh_trust

router=APIRouter(prefix='/remotos')
ACCOUNT=pwd.getpwuid(os.geteuid())
HOME=Path(ACCOUNT.pw_dir).resolve()
CONFIG=HOME/'.config'/'paje'/'saci-remotes'
REGISTRY=CONFIG/'connections.json'
LOCK=threading.RLock()
SESSION={}
IDENT=re.compile(r'^[a-f0-9]{24}$')
HOST=re.compile(r'^[A-Za-z0-9.:-]{1,253}$')
BUCKET=re.compile(r'^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$')
CONFIG_NAME=re.compile(r'^[A-Za-z0-9 _.-]{1,80}$')
PROVIDERS=('s3','sftp','smb','webdav','ftps','mega','drive','onedrive','dropbox','box','configured')
CLOUD={'drive','onedrive','dropbox','box','configured'}
ROOT_CONFIGS=(HOME/'.config'/'rclone'/'rclone.conf', HOME/'.rclone.conf')

class Connection(BaseModel):
    name: str=Field(min_length=1,max_length=80)
    provider: Literal['s3','sftp','smb','webdav','ftps','mega','drive','onedrive','dropbox','box','configured']
    host: str=Field(default='',max_length=253)
    port: int=Field(default=0,ge=0,le=65535)
    username: str=Field(default='',max_length=256)
    password: SecretStr=SecretStr('')
    endpoint: str=Field(default='',max_length=2048)
    region: str=Field(default='us-east-1',max_length=64)
    bucket: str=Field(default='',max_length=63)
    prefix: str=Field(default='',max_length=1024)
    access_key: SecretStr=SecretStr('')
    secret_key: SecretStr=SecretStr('')
    session_token: SecretStr=SecretStr('')
    known_hosts: str=Field(default='',max_length=8192)
    ssh_trust_token: str=Field(default='',max_length=80)
    ca_pem:str=Field(default='',max_length=32768)
    domain: str=Field(default='WORKGROUP',max_length=80)
    configured: str=Field(default='',max_length=80)
    writable:bool=False
    libraries: list[Literal['Pictures','Music','Videos','Documents','Books','Models3D']]=Field(default_factory=list,max_length=6)

def fail(message,code=400):
    raise HTTPException(code,message)

def executable():
    for p in (Path('/usr/local/bin/rclone'),Path('/mnt/saci-apps/runtime/rclone')):
        if p.is_file() and os.access(p,os.X_OK):
            return str(p)
    return None

def settings():
    if not REGISTRY.is_file():return {}
    try:
        value=json.loads(REGISTRY.read_text())
        return value if isinstance(value,dict) else {}
    except (OSError,ValueError):return {}

def save(value):
    CONFIG.mkdir(parents=True,exist_ok=True,mode=0o700)
    CONFIG.chmod(0o700)
    with tempfile.NamedTemporaryFile('w',dir=CONFIG,delete=False) as f:
        f.write(json.dumps(value,ensure_ascii=False));name=f.name
    os.chmod(name,0o600);os.replace(name,REGISTRY)

def root_path(text,allow_absolute=False):
    if not text:return ''
    text=text.strip()
    absolute=text.startswith('/')
    if absolute and not allow_absolute:fail('Caminho remoto deve ser relativo.')
    parts=text.strip('/').split('/')
    if parts==['']:return '/' if absolute else ''
    if any(not p or p in ('.','..') or '\x00' in p or '\\' in p or ':' in p for p in parts):
        fail('Caminho remoto inválido.')
    return ('/' if absolute else '')+'/'.join(parts)

def secure_url(value):
    try:
        parsed=urlsplit(value)
        if (parsed.scheme!='https' and not (parsed.scheme=='http' and parsed.hostname=='127.0.0.1' and parsed.port)) or not parsed.hostname or parsed.username or parsed.password or parsed.fragment or parsed.query:
            raise ValueError()
        return value.rstrip('/')
    except ValueError:fail('Informe um endpoint HTTPS válido, sem credenciais na URL.')

def safe_host(value):
    if not HOST.fullmatch(value) or value.startswith('-') or value.endswith('.'):
        fail('Servidor inválido.')
    return value

def run(args,env=None,binary=False,stdin=None):
    exe=executable()
    if not exe:fail('O componente rclone não está disponível.',503)
    options={'HOME':str(HOME),'PATH':'/usr/local/bin:/usr/bin:/bin','LANG':'C.UTF-8'}
    if env:options.update(env)
    try:
        result=subprocess.run([exe,*args],env=options,input=stdin,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
                              timeout=11,check=False)
    except (OSError,subprocess.SubprocessError):fail('Não foi possível conectar ao armazenamento remoto.',502)
    if result.returncode:
        # Never copy credentials or remote-provided diagnostics back to the UI.
        if env and env.get('RCLONE_CONFIG_PAJE_TYPE')=='sftp':
            diagnostic=result.stderr.lower()
            if any(message in diagnostic for message in (b'knownhosts: key mismatch', b'knownhosts: key is unknown')):
                fail('A chave SSH apresentada não corresponde à confiança salva. Confira a identidade do servidor.',409)
        fail('Conexão recusada, credencial inválida ou armazenamento indisponível.',502)
    if len(result.stdout)>5*1024*1024:fail('Resposta remota excede o limite.',413)
    return result.stdout if binary else result.stdout.decode('utf-8','replace')

def obscure(text):
    return run(['obscure','-'],stdin=text.encode()).strip() if text else ''

def configured_file():
    return next((str(p) for p in ROOT_CONFIGS if p.is_file() and not p.is_symlink()),None)

def session_sftp_password(key, host, port, username):
    if not key:
        return '', ''
    with LOCK:
        saved=settings().get(key,{})
        session=SESSION.get(key,{})
        if (saved.get('provider')!='sftp' or saved.get('host','').strip().lower()!=host
                or (saved.get('port') or 22)!=port or saved.get('username')!=username):
            return '', ''
        return session.get('password',''), session.get('env',{}).get('RCLONE_CONFIG_PAJE_PASS','')

def compile_connection(c,key=None):
    provider=c.provider
    meta=c.model_dump(exclude={'password','access_key','secret_key','session_token','known_hosts',
                               'ssh_trust_token','ca_pem'})
    meta['name']=c.name.strip()
    meta['libraries']=list(dict.fromkeys(c.libraries)) if provider=='s3' else []
    if not meta['name']:fail('Nome inválido.')
    env={};config='/dev/null';remote='paje';base=root_path(c.prefix,provider=='sftp')
    opts={}
    password=c.password.get_secret_value()
    transport=None
    if provider=='s3':
        if not BUCKET.fullmatch(c.bucket):fail('Informe um bucket S3 válido.')
        if not re.fullmatch(r'[a-z0-9-]{1,64}',c.region):fail('Região S3 inválida.')
        access=c.access_key.get_secret_value();secret=c.secret_key.get_secret_value()
        if not access or not secret:fail('Informe uma credencial AWS com permissão para listar o bucket.')
        opts={'type':'s3','provider':'Other' if c.endpoint else 'AWS','region':c.region,
              'access_key_id':access,'secret_access_key':secret,'env_auth':'false','directory_markers':'true'}
        if c.endpoint:opts['endpoint']=secure_url(c.endpoint);opts['force_path_style']='true'
        if c.session_token.get_secret_value():opts['session_token']=c.session_token.get_secret_value()
        base=c.bucket+('/'+base if base else '')
    elif provider in ('sftp','smb','ftps'):
        if not c.username:fail('Informe o usuário.')
        host,port=ssh_trust.endpoint(c.host,c.port) if provider=='sftp' else (safe_host(c.host),c.port)
        opts={'type':'ftp' if provider=='ftps' else provider,'host':host,'user':c.username}
        if port:opts['port']=str(port)
        if provider=='sftp':
            meta.update(host=host,port=port)
            opts['known_hosts_file']=ssh_trust.known_hosts_file(CONFIG,HOME,host,port,c.known_hosts,c.ssh_trust_token)
            opts['disable_hashcheck']='true'
        remembered=''
        if not password and provider=='sftp':
            password,remembered=session_sftp_password(key,host,port,c.username)
        opts['pass']=remembered or obscure(password)
        if provider=='sftp':
            key_file=None
            if not opts['pass']:
                identity=next((p for p in (HOME/'.ssh'/'id_ed25519',HOME/'.ssh'/'id_rsa') if p.is_file()),None)
                if identity is None:fail('Informe a senha ou configure uma chave SSH local.')
                key_file=opts['key_file']=str(identity)
            meta['sftp_auth']='key' if key_file else 'password'
            if sftp_session.available() and (password or key_file):
                transport=sftp_session.SftpSession(host,port,c.username,opts['known_hosts_file'],password,key_file,base)
        if provider=='smb':opts['domain']=c.domain or 'WORKGROUP'
        if provider=='ftps':opts['explicit_tls']='true'
    elif provider=='webdav':
        opts={'type':'webdav','url':secure_url(c.endpoint),'vendor':'other','user':c.username,'pass':obscure(password)}
    elif provider=='mega':
        if not c.username or not password:fail('Informe a conta MEGA e a senha.')
        opts={'type':'mega','user':c.username,'pass':obscure(password)}
    elif provider in CLOUD:
        config=configured_file()
        if not config:fail('Configure primeiro a conta no rclone da sua conta local.')
        if not CONFIG_NAME.fullmatch(c.configured) or c.configured.startswith('-'):fail('Nome de conexão configurada inválido.')
        names=run(['listremotes','--config',config]).splitlines()
        if c.configured+':' not in names:fail('Conexão não encontrada no rclone.')
        remote=c.configured
    else:fail('Provedor não suportado.')
    if c.ca_pem:
        if provider not in ('s3','webdav','ftps'):fail('Certificado CA não se aplica a este protocolo.')
        import ssl,hashlib
        try:
            ssl.create_default_context().load_verify_locations(cadata=c.ca_pem)
        except (ValueError,ssl.SSLError):fail('Certificado CA inválido.')
        CONFIG.mkdir(parents=True,exist_ok=True,mode=0o700)
        ca=CONFIG/('ca-'+hashlib.sha256(c.ca_pem.encode()).hexdigest()[:24]+'.pem')
        if not ca.exists():
            with ca.open('x') as out:out.write(c.ca_pem)
        ca.chmod(0o600);env['RCLONE_CA_CERT']=str(ca)
    for name,value in opts.items():env['RCLONE_CONFIG_PAJE_'+name.upper()]=value
    session={'env':env,'config':config,'remote':remote,'base':base,'writable':c.writable}
    if provider=='sftp':
        session.update(password=password,transport=transport)
    return meta,session

def target(session,relative=''):
    relative=root_path(relative)
    base=session['base']
    return session['remote']+':'+(base.rstrip('/')+('/' if base and relative else '')+relative if base!='/' else '/'+relative)

def sftp_path(session,relative):
    return target(session,relative).partition(':')[2] or '.'


def list_remote(session,relative='',deadline=None):
    if transport:=session.get('transport'):
        return transport.list(sftp_path(session,relative), deadline or time.monotonic()+9)
    # Restrict invocation to a read-only directory listing, never an arbitrary command.
    raw=run(['lsjson',target(session,relative),'--config',session['config'],'--max-depth','1',
             '--contimeout','3s','--timeout','5s','--retries','1','--low-level-retries','1','--no-mimetype'],session['env'])
    try:result=json.loads(raw)
    except ValueError:fail('Resposta de armazenamento inválida.',502)
    if not isinstance(result,list):fail('Resposta de armazenamento inválida.',502)
    if len(result)>5000:fail('A pasta remota contém itens demais. Selecione um prefixo menor.',413)
    return result

def ensure_unique_libraries(data,key,meta):
    assigned={v for k,c in data.items() if k!=key for v in c.get('libraries',[])}
    if assigned.intersection(meta.get('libraries',[])):fail('Uma biblioteca já está associada a outra conexão S3.',409)

def public_connections():
    with LOCK:
        items=[dict(id=k,**v,connected=k in SESSION) for k,v in settings().items()]
        if LOCAL_GATEWAY and LOCAL_GATEWAY.poll() is None and LOCAL_META:
            items.insert(0,dict(id=LOCAL_ID,**LOCAL_META,connected=True))
        elif LOCAL_GATEWAY:stop_gateway()
        return items

@router.get('')
def list_connections():
    return {'available':bool(executable()),'connections':public_connections(),'providers':list(PROVIDERS)}

def close_session(session):
    if session and session.get('transport'):
        session['transport'].close()


def validate_session(session):
    try:
        list_remote(session)
    except BaseException:
        close_session(session)
        raise


@router.post('')
def connect(c:Connection):
    meta,session=compile_connection(c)
    validate_session(session)
    import secrets
    key=secrets.token_hex(12)
    with LOCK:
        data=settings();ensure_unique_libraries(data,key,meta);data[key]=meta;save(data);SESSION[key]=session
    return {'id':key,**meta,'connected':True}

@router.post('/{key}/connect')
def reconnect(key:str,c:Connection):
    if not IDENT.fullmatch(key):fail('Conexão inválida.')
    meta,session=compile_connection(c,key)
    validate_session(session)
    with LOCK:
        data=settings()
        if key not in data:
            close_session(session)
            fail('Conexão não encontrada.',404)
        ensure_unique_libraries(data,key,meta);data[key]=meta;save(data)
        close_session(SESSION.get(key))
        SESSION[key]=session
        if (backup_settings() or {}).get('connection')==key:(CONFIG/'backup-credential.json').unlink(missing_ok=True)
    return {'id':key,**meta,'connected':True}

@router.post('/{key}/resume')
def resume_sftp(key:str):
    if not IDENT.fullmatch(key):fail('Conexão inválida.')
    with LOCK:
        saved=settings().get(key)
        if not saved or saved['provider']!='sftp':
            fail('Conexão SFTP não encontrada.',404)
        if key in SESSION:
            return {'id':key,**saved,'connected':True}
        if saved.get('sftp_auth')!='key':
            raise HTTPException(409, {'code':'sftp_session_required','message':'Conecte este disco SFTP.'})
    _,session=compile_connection(Connection(**saved))
    validate_session(session)
    with LOCK:
        if settings().get(key)!=saved:
            close_session(session)
            fail('A conexão mudou. Abra o disco novamente.',409)
        if key in SESSION:
            close_session(session)
        else:
            SESSION[key]=session
        return {'id':key,**saved,'connected':True}


@router.delete('/{key}')
def remove_connection(key:str):
    if not IDENT.fullmatch(key):fail('Conexão inválida.')
    with LOCK:
        data=settings();data.pop(key,None);save(data);close_session(SESSION.pop(key,None))
        if (backup_settings() or {}).get('connection')==key:(CONFIG/'backup-credential.json').unlink(missing_ok=True)
    return {'ok':True}

def remote_path(path):
    names=path.split('/')
    if len(names)<2 or names[0]!='@remote' or not IDENT.fullmatch(names[1]):fail('Conexão inválida.')
    relative=root_path('/'.join(names[2:]))
    with LOCK:session=SESSION.get(names[1])
    if not session:
        raise HTTPException(409, {'code':'sftp_session_required','message':'Conecte novamente o armazenamento remoto.'})
    return names[1],session,relative

def remote_entry(parent,v):
    name=v.get('Name','')
    if (not name or name in ('.','..') or any(c in name for c in ('/','\\',':','\x00'))
            or v.get('regular',True) is False):
        return None
    return {'name':name,'path':parent.rstrip('/')+'/'+name,'parent':parent,'type':'dir' if v.get('IsDir') else 'file',
            'size':max(0,int(v.get('Size',0) or 0)),'mtime':v.get('ModTime') or '',
            'hidden':name.startswith('.'),'starred':False,'childCount':None,'markers':[],
            'permissions':v.get('permissions') or 'r--','mode':v.get('mode'),'owner':v.get('owner',''),'content':'','src':''}


def folder(path):
    if path=='@remote':
        return [dict(name=v['name'],path='@remote/'+v['id'],parent='@remote',type='dir',hidden=False,size=0,mtime='',starred=False) for v in public_connections()]
    _,session,relative=remote_path(path)
    return [row for v in list_remote(session,relative) if (row:=remote_entry(path,v)) is not None]

def remote_search_rows(path,session,relative,options):
    from collections import deque
    if not session.get('transport'):
        depth='8' if options.recursive else '1'
        args=['lsjson',target(session,relative),'--config',session['config'],'--max-depth',depth,
              '--contimeout','3s','--timeout','5s','--retries','1','--low-level-retries','1','--no-mimetype']
        if options.recursive:args.append('--recursive')
        try:data=json.loads(run(args,session['env']))
        except ValueError:fail('Resposta de armazenamento inválida.',502)
        if not isinstance(data,list):fail('Resposta de armazenamento inválida.',502)
        rows=[]
        for value in data[:5000]:
            relative_entry=value.get('Path','')
            if any(not part or part in ('.','..') for part in relative_entry.split('/')):
                continue
            parent=relative_entry.rpartition('/')[0]
            row=remote_entry(path+'/'+parent if parent else path,value)
            if row:rows.append(row)
        return rows, len(data)>5000 or options.recursive and any(
            row['type']=='dir' and row['path'].removeprefix(path+'/').count('/')>=7 for row in rows)

    deadline=time.monotonic()+7
    queue=deque([(path,relative,0)])
    rows=[]
    partial=False
    for _ in range(100):
        if not queue:
            break
        parent,folder_name,depth=queue.popleft()
        if time.monotonic()>=deadline or len(rows)>=5000:
            return rows,True
        try:
            listing=list_remote(session,folder_name,deadline)
        except HTTPException as error:
            if parent==path or error.status_code==409:
                raise
            partial=True
            continue
        for value in listing:
            row=remote_entry(parent,value)
            if row is None or (row['hidden'] and not options.hidden):
                continue
            rows.append(row)
            if options.recursive and row['type']=='dir':
                if depth>=23:
                    partial=True
                else:
                    queue.append((row['path'],'/'.join(filter(None,(folder_name,row['name']))),depth+1))
    return rows[:5000],partial or bool(queue) or len(rows)>5000


@router.post('/search')
def search_remote(options:busca.Search):
    from servidor import arquivos as fs, etiquetas
    from sqlalchemy import create_engine
    if options.date_kind=='birth' and (options.date_from or options.date_to):
        fail('A data de criação não está disponível no SFTP. Use a data de modificação.',422)
    _,session,relative=remote_path(options.path)
    if options.permissions and not session.get('transport'):
        fail('Este conector não informou as permissões dos arquivos. Retire esse filtro.',422)
    rows,partial=remote_search_rows(options.path,session,relative,options)
    indexed={row['path']:row for row in rows}
    metadata=[]
    links=[]
    for row in indexed.values():
        try:mtime=datetime.fromisoformat(row['mtime']).timestamp()
        except (ValueError,OverflowError,TypeError):mtime=None
        metadata.append((row['path'],row['parent'],row['name'],busca.fold(row['name']),row['type'],
                         busca.fold(os.path.splitext(row['name'])[1][1:]) if row['type']=='file' else '',
                         row['size'],mtime,None,row['mode'],0))
        tags=row['tags']=fs.tags_for(row['path'],None,row['name'])
        for tag in tags:
            try:links.append((row['path'],etiquetas.normalized(tag)[0]))
            except HTTPException:continue
    filters=[]
    if options.collection:
        with etiquetas.lock, etiquetas.database().connect() as c:
            filters=list(c.exec_driver_sql('SELECT collection,tag,kind FROM filters WHERE collection=?',
                                           (etiquetas.normalized(options.collection)[0],)))
    engine=create_engine('sqlite://')
    try:
        with engine.begin() as c:
            busca.initialize(c)
            c.exec_driver_sql('CREATE TABLE links (path TEXT,id TEXT,PRIMARY KEY(path,id))')
            c.exec_driver_sql('CREATE TABLE filters (collection TEXT,tag TEXT,kind TEXT)')
            if metadata:c.exec_driver_sql(busca.UPSERT,metadata)
            if links:c.exec_driver_sql('INSERT OR IGNORE INTO links VALUES (?,?)',links)
            if filters:c.exec_driver_sql('INSERT INTO filters VALUES (?,?,?)',[tuple(row) for row in filters])
            result=busca.search_index(c,options,etiquetas.normalized,lambda _,items:items)
        return dict(items=[indexed[row['path']] for row in result['items']], indexing=False,
                    limited=result['limited'],partial=partial)
    finally:
        engine.dispose()


def item(path):
    if path=='@remote':return {'name':'Discos remotos','path':path,'type':'dir','hidden':False,'size':0,'mtime':''}
    key,session,relative=remote_path(path)
    if not relative:
        row=LOCAL_META if key==LOCAL_ID else settings().get(key,{})
        return {'name':row.get('name',key),'path':path,'type':'dir','hidden':False,'size':0,'mtime':''}
    parent,_,name=path.rpartition('/')
    if transport:=session.get('transport'):
        found=remote_entry(parent,transport.stat(sftp_path(session,relative),name,time.monotonic()+8))
    else:
        found=next((r for r in folder(parent) if r['path']==path),None)
    if not found:fail('Arquivo remoto não encontrado.',404)
    return found

def read(path):
    key,session,relative=remote_path(path)
    if not relative:fail('Selecione um arquivo remoto.')
    value=item(path)
    if value['type']!='file':fail('Selecione um arquivo remoto.')
    if value['size']>3*1024*1024:fail('A prévia aceita arquivos de até 3 MiB.',413)
    if transport:=session.get('transport'):
        data=transport.read(sftp_path(session,relative),0,3*1024*1024+1,value['size'],time.monotonic()+6)
    else:
        data=run(['cat',target(session,relative),'--config',session['config'],'--count',str(3*1024*1024+1),
                  '--contimeout','3s','--timeout','5s','--retries','1','--low-level-retries','1'],session['env'],True)
    if len(data)>3*1024*1024:fail('A prévia aceita arquivos de até 3 MiB.',413)
    for signature,mime in [(b'\x89PNG\r\n\x1a\n','image/png'),(b'\xff\xd8\xff','image/jpeg'),(b'GIF87a','image/gif'),(b'GIF89a','image/gif')]:
        if data.startswith(signature):return {'src':'data:'+mime+';base64,'+base64.b64encode(data).decode(),'content':''}
    try:
        if b'\0' not in data:return {'content':data.decode('utf-8'),'src':None}
    except UnicodeDecodeError:pass
    fail('Formato indisponível para prévia remota.',415)


def read_chunk(path, size, offset, limit):
    _, session, relative=remote_path(path)
    if not relative:
        fail('Selecione um arquivo remoto.')
    entry=item(path)
    if entry['type']!='file' or entry['size']!=size:
        fail('O arquivo remoto mudou. Selecione-o novamente.',409)
    count=min(limit,size-offset)
    if not count:
        return b''
    if transport:=session.get('transport'):
        data=transport.read(sftp_path(session,relative),offset,count,size,time.monotonic()+6)
    else:
        data=run(['cat',target(session,relative),'--config',session['config'],
                  '--offset',str(offset),'--count',str(count),
                  '--contimeout','3s','--timeout','5s','--retries','1','--low-level-retries','1'],
                 session['env'],True)
    if len(data)!=count:
        fail('O arquivo remoto mudou durante a leitura.',409)
    return data

# A local S3-compatible gateway for the six designated libraries. It never
# publishes Downloads, Projects, the desktop, or account configuration.
LIBRARY_NAMES={'Pictures':'pictures','Music':'music','Videos':'videos','Documents':'documents','Books':'books','Models3D':'models-3d'}
LOCAL_ID='0'*24
LOCAL_GATEWAY=None
LOCAL_META=None

def workspace_path():
    return HOME.parent/'Workspace' if HOME.name=='system' else HOME/'pajeWorkspace'

def stop_gateway():
    global LOCAL_GATEWAY, LOCAL_META
    if LOCAL_GATEWAY and LOCAL_GATEWAY.poll() is None:
        import signal
        try:os.killpg(LOCAL_GATEWAY.pid,signal.SIGTERM)
        except OSError:pass
    LOCAL_GATEWAY=None;LOCAL_META=None;SESSION.pop(LOCAL_ID,None)

@router.post('/local/start')
def start_gateway():
    global LOCAL_GATEWAY, LOCAL_META
    import secrets
    import socket
    import time
    with LOCK:
        if LOCAL_GATEWAY and LOCAL_GATEWAY.poll() is None and LOCAL_META:
            return {'id':LOCAL_ID,**LOCAL_META,'connected':True}
        stop_gateway()
        exe=executable()
        if not exe:fail('O componente rclone não está disponível.',503)
        root=workspace_path()
        root.mkdir(mode=0o700,parents=True,exist_ok=True)
        mappings=[]
        for folder,bucket in LIBRARY_NAMES.items():
            p=root/folder;p.mkdir(mode=0o700,exist_ok=True)
            if p.is_symlink() or not p.is_dir() or p.resolve()!=p:fail('Biblioteca local inválida.',409)
            mappings.append(bucket+'='+str(p))
        with socket.socket() as reserved:
            reserved.bind(('127.0.0.1',0));port=reserved.getsockname()[1]
        access=secrets.token_hex(12);secret=secrets.token_hex(32)
        environment={'HOME':str(HOME),'PATH':'/usr/local/bin:/usr/bin:/bin','LANG':'C.UTF-8',
                     'RCLONE_CONFIG_STORAGE_TYPE':'combine','RCLONE_CONFIG_STORAGE_UPSTREAMS':' '.join(mappings),
                     'RCLONE_AUTH_KEY':'"'+access+','+secret+'"'}
        timeout='/usr/bin/timeout'
        if not Path(timeout).is_file():fail('Serviço local de teste indisponível.',503)
        try:
            LOCAL_GATEWAY=subprocess.Popen([timeout,'-k','5s','600s',exe,'serve','s3','storage:','--config','/dev/null',
              '--addr','127.0.0.1:'+str(port),'--directory-markers','--dir-cache-time','1s'],
              env=environment,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,start_new_session=True)
        except OSError:fail('Não foi possível iniciar o armazenamento local.',503)
        session={'config':'/dev/null','remote':'paje','base':'','writable':True,'env':{
            'RCLONE_CONFIG_PAJE_TYPE':'s3','RCLONE_CONFIG_PAJE_PROVIDER':'Rclone',
            'RCLONE_CONFIG_PAJE_ENDPOINT':'http://127.0.0.1:'+str(port),
            'RCLONE_CONFIG_PAJE_ACCESS_KEY_ID':access,'RCLONE_CONFIG_PAJE_SECRET_ACCESS_KEY':secret,
            'RCLONE_CONFIG_PAJE_FORCE_PATH_STYLE':'true','RCLONE_CONFIG_PAJE_DIRECTORY_MARKERS':'true'}}
        # Wait for the local listener then verify a signed S3 request.
        try:
            for _ in range(20):
                if LOCAL_GATEWAY.poll() is not None:raise OSError()
                try:
                    with socket.create_connection(('127.0.0.1',port),timeout=.15):break
                except OSError:time.sleep(.1)
            else:raise OSError()
            list_remote(session)
        except (OSError,HTTPException):
            stop_gateway();fail('Não foi possível validar o gateway S3 local.',502)
        SESSION[LOCAL_ID]=session
        LOCAL_META={'name':'Bibliotecas locais S3','provider':'s3','libraries':[],'local':True,'writable':True}
        return {'id':LOCAL_ID,**LOCAL_META,'connected':True}

@router.post('/local/stop')
def end_gateway():
    with LOCK:stop_gateway()
    return {'ok':True}

# Explicit copy transactions across local libraries and configured remotes.
# No synchronization, recursion, deletion or overwrite is performed.
JOBS={}
JOB_LOCK=threading.RLock()

class Transfer(BaseModel):
    source:str=Field(min_length=1,max_length=4096)
    destination:str=Field(min_length=1,max_length=4096)

def local_library(path):
    if path.startswith('@remote/'+LOCAL_ID+'/'):
        components=path.split('/')[2:]
        folder=next((k for k,v in LIBRARY_NAMES.items() if v==components[0]),None)
        if not folder:fail('Biblioteca local inválida.')
        path='/'.join([folder,*components[1:]])
    parts=path.split('/')
    if not parts or parts[0] not in LIBRARY_NAMES or any(not p or p in ('.','..') or p.startswith('.') or '\x00' in p or '\\' in p for p in parts):
        fail('Transferências híbridas são permitidas apenas nas bibliotecas pessoais.')
    root=workspace_path()
    current=root
    for component in parts:
        current=current/component
        if current.is_symlink():fail('Links simbólicos não podem ser transferidos.')
    if current.resolve()!=current:fail('Caminho local inválido.')
    return current

def endpoint(path,role):
    if path.startswith('@remote/') and not path.startswith('@remote/'+LOCAL_ID+'/'):
        _,session,relative=remote_path(path)
        alias='pajesrc' if role=='src' else 'pajedst'
        if session['config']=='/dev/null':
            env={k.replace('RCLONE_CONFIG_PAJE_','RCLONE_CONFIG_'+alias.upper()+'_',1):v for k,v in session['env'].items()}
            renamed={**session,'remote':alias,'env':env}
            return {'path':target(renamed,relative),'config':'/dev/null','env':env,'remote':True,'virtual':path}
        return {'path':target(session,relative),'config':session['config'],'env':{},'remote':True,'virtual':path}
    return {'path':str(local_library(path)),'config':'/dev/null','env':{},'remote':False,'virtual':path}

def run_copy(args,env):
    exe=executable()
    if not exe:fail('O componente rclone não está disponível.',503)
    options={'HOME':str(HOME),'PATH':'/usr/local/bin:/usr/bin:/bin','LANG':'C.UTF-8',**env}
    result=subprocess.run([exe,*args],env=options,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,
                          timeout=600,check=False)
    if result.returncode:raise RuntimeError('A transferência não foi concluída; verifique o destino.')

@router.post('/transfer')
def transfer(value:Transfer):
    import secrets
    if value.source==value.destination:fail('Origem e destino são iguais.')
    source=endpoint(value.source,'src');destination=endpoint(value.destination,'dst')
    if source['remote']:
        row=item(value.source)
        if row.get('type')!='file':fail('Selecione um arquivo individual.')
        name=row['name'];expected=row.get('size')
    else:
        p=Path(source['path'])
        if not p.is_file() or p.is_symlink():fail('Selecione um arquivo regular.')
        name=p.name;expected=p.stat().st_size
    if '/' in name or '\\' in name or name.startswith('.') or '\x00' in name:fail('Nome de arquivo inválido.')
    if destination['remote']:
        _,ds,_=remote_path(value.destination)
        if not ds.get('writable'):fail('A conexão de destino está somente leitura.',403)
        if any(r['name']==name for r in folder(value.destination)):fail('Já existe um objeto com esse nome no destino.',409)
        final=destination['path'].rstrip('/')+('/' if not destination['path'].endswith(':') else '')+name
    else:
        parent=Path(destination['path'])
        if not parent.is_dir() or parent.is_symlink():fail('Destino local indisponível.')
        final=str(parent/name)
        if Path(final).exists() or Path(final).is_symlink():fail('Já existe um arquivo com esse nome no destino.',409)
    configs={x['config'] for x in (source,destination) if x['config']!='/dev/null'}
    if len(configs)>1:fail('Conexões de configurações diferentes não podem ser combinadas.')
    config=next(iter(configs),'/dev/null')
    env={**source['env'],**destination['env']}
    with JOB_LOCK:
        if sum(x['state'] in ('queued','running') for x in JOBS.values())>=4:fail('Há transferências em andamento.',429)
        if len(JOBS)>100:
            for ident in list(JOBS):
                if JOBS[ident]['state'] not in ('queued','running'):del JOBS[ident]
                if len(JOBS)<80:break
        key=secrets.token_hex(12);JOBS[key]={'id':key,'state':'queued','name':name,'size':expected}
    def worker():
        with JOB_LOCK:JOBS[key]['state']='running'
        stage=None
        try:
            if destination['remote']:target_path=final
            else:
                # Copy to a private sibling then link atomically without overwriting.
                stage=tempfile.TemporaryDirectory(prefix='.transfer-',dir=str(Path(final).parent))
                target_path=str(Path(stage.name)/'item')
            run_copy(['copyto',source['path'],target_path,'--config',config,'--immutable',
                      '--contimeout','10s','--timeout','60s','--retries','1','--low-level-retries','2'],env)
            if stage:
                if expected is not None and Path(target_path).stat().st_size!=expected:raise RuntimeError('Tamanho recebido divergente.')
                os.link(target_path,final)
            with JOB_LOCK:JOBS[key]['state']='done'
        except (OSError,RuntimeError,subprocess.SubprocessError,HTTPException):
            with JOB_LOCK:JOBS[key]['state']='failed'
        finally:
            if stage:stage.cleanup()
    threading.Thread(target=worker,daemon=True).start()
    return {'id':key,'state':'queued','name':name}

@router.get('/transfer/{key}')
def transfer_status(key:str):
    if not IDENT.fullmatch(key):fail('Transferência inválida.')
    with JOB_LOCK:
        if key not in JOBS:fail('Transferência não encontrada.',404)
        return dict(JOBS[key])

@router.get('/lab-trust')
def lab_trust():
    # Public material only, from the read-only development share. Never
    # import passwords or a trust policy from an arbitrary file path.
    root=Path('/mnt/saci-apps/runtime/lab-trust')
    if not root.is_dir():return {}
    result={}
    for name,key in [('known_hosts','known_hosts'),('ca.pem','ca_pem')]:
        path=root/name
        if path.is_file() and not path.is_symlink() and path.stat().st_size<=32768:
            result[key]=path.read_text()
    config=root/'connections.json'
    if config.is_file() and not config.is_symlink() and config.stat().st_size<=8192:
        try:result['connections']=json.loads(config.read_text())
        except ValueError:pass
    return result

@router.get('/storage-policy')
def storage_policy():
    """Report actual filesystem backing each bucket. Never claim UFS compression."""
    mounts=[]
    try:
        data=subprocess.run(['/sbin/mount','-p'],capture_output=True,text=True,timeout=3,check=True).stdout
        for line in data.splitlines():
            f=line.split()
            if len(f)>=3:mounts.append((f[0],f[1],f[2]))
    except (OSError,subprocess.SubprocessError):pass
    result=[]
    for folder,bucket in LIBRARY_NAMES.items():
        path=str(workspace_path()/folder)
        match=max((x for x in mounts if path==x[1] or path.startswith(x[1].rstrip('/')+'/')),key=lambda x:len(x[1]),default=None)
        fs=match[2] if match else 'unknown'
        compression='unavailable'
        if fs=='zfs':
            try:
                compression=subprocess.run(['/sbin/zfs','get','-H','-o','value','compression',match[0]],capture_output=True,text=True,timeout=3,check=True).stdout.strip()
            except (OSError,subprocess.SubprocessError):compression='unknown'
        result.append({'folder':folder,'bucket':bucket,'filesystem':fs,'compression':compression,'desired':'lz4'})
    return {'libraries':result,'local_only':['Downloads','Projects','Desktop'],'automatic_upload':False}

class RemoteOperation(BaseModel):
    action:Literal['mkdir','create','write','rename','delete']
    path:str=Field(min_length=1,max_length=4096)
    name:str=Field(default='',max_length=255)
    content:str=Field(default='',max_length=3*1024*1024)
    expected_size:int|None=None
    expected_mtime:str=''
    confirm:bool=False

def write_session(path):
    key,session,relative=remote_path(path)
    if not session.get('writable'):fail('Conexão somente leitura. Ative a edição nas configurações.',403)
    if key==LOCAL_ID and (not relative or relative.split('/')[0] not in LIBRARY_NAMES.values()):
        fail('Selecione uma biblioteca S3 local.')
    return key,session,relative

def child_name(name):
    if not name or name in ('.','..') or name.startswith('.') or any(c in name for c in ('/','\\',':','\x00')):fail('Nome inválido.')
    return name

def command_for(session,command,*paths,stdin=None):
    return run([command,*paths,'--config',session['config'],'--contimeout','3s','--timeout','5s',
                '--retries','1','--low-level-retries','1'],session['env'],stdin=stdin)

@router.post('/operation')
def operation(value:RemoteOperation):
    if not value.confirm:fail('A operação precisa de confirmação.')
    key,session,relative=write_session(value.path)
    if value.action in ('mkdir','create'):
        name=child_name(value.name)
        # Check exact parent listing; never replace an object on create.
        if any(r['name']==name for r in folder(value.path)):fail('Já existe um item com esse nome.',409)
        new=relative.rstrip('/')+('/' if relative else '')+name
        if value.action=='mkdir':
            command_for(session,'mkdir',target(session,new))
        else:
            command_for(session,'rcat',target(session,new),'--immutable','--size',str(len(value.content.encode())),stdin=value.content.encode())
        return {'ok':True}
    if not relative or key==LOCAL_ID and '/' not in relative:fail('A raiz da biblioteca é protegida.')
    row=item(value.path)
    if row.get('type')!='file':fail('Esta operação aceita arquivos individuais; pastas não são removidas recursivamente.')
    if value.action=='write':
        if value.expected_size!=row.get('size') or value.expected_mtime!=row.get('mtime'):
            fail('O arquivo foi alterado. Reabra antes de salvar.',409)
        if row['size']>3*1024*1024 or len(value.content.encode())>3*1024*1024:fail('O editor aceita até 3 MiB.',413)
        command_for(session,'rcat',target(session,relative),'--size',str(len(value.content.encode())),stdin=value.content.encode())
    elif value.action=='rename':
        name=child_name(value.name)
        parent=value.path.rpartition('/')[0]
        if any(r['name']==name for r in folder(parent)):fail('Já existe um item com esse nome.',409)
        new=relative.rpartition('/')[0]
        new=(new+'/' if new else '')+name
        command_for(session,'moveto',target(session,relative),target(session,new),'--immutable')
    elif value.action=='delete':
        # Exact file only. No purge, rmdirs, recursive deletion or sync.
        command_for(session,'deletefile',target(session,relative))
    return {'ok':True}

# Backup configuration is stored separately from connector credentials.
BACKUP_FILE=CONFIG/'backup.json'
BackupLibrary=Literal['Pictures','Music','Videos','Documents','Books','Models3D']
class BackupConfig(BaseModel):
    connection:str=Field(max_length=32)
    libraries:list[BackupLibrary]=Field(min_length=1,max_length=6)
    prefix:str=Field(default='backups',max_length=512)
    schedule_hours:int=Field(default=0,ge=0,le=720)
    remember:bool=False

def backup_settings():
    try:return json.loads(BACKUP_FILE.read_text())
    except (OSError,ValueError):return None

@router.get('/backup')
def get_backup():
    return {'schedule':schedule_status(),'configuration':backup_settings(),'connections':[c for c in public_connections() if c.get('provider')=='s3' and not c.get('local')],'libraries':list(LIBRARY_NAMES)}

@router.post('/backup')
def set_backup(value:BackupConfig):
    if not IDENT.fullmatch(value.connection) or value.connection==LOCAL_ID:fail('Selecione um bucket S3 remoto.')
    row=settings().get(value.connection)
    if not row or row.get('provider')!='s3':fail('Conexão S3 não encontrada.')
    root_path(value.prefix)
    if value.remember:
        if not value.schedule_hours:fail('Ative o agendamento antes de guardar a credencial.')
        with LOCK:session=SESSION.get(value.connection)
        if not session or not session.get('writable'):fail('Conecte o bucket com escrita antes de salvar a credencial.')
        if session.get('config')!='/dev/null' or session['env'].get('RCLONE_CONFIG_PAJE_TYPE')!='s3':fail('Somente credenciais S3 diretas podem ser lembradas.')
        write_private(CONFIG/'backup-credential.json',{'connection':value.connection,'session':session})
    else:
        (CONFIG/'backup-credential.json').unlink(missing_ok=True)
    CONFIG.mkdir(parents=True,mode=0o700,exist_ok=True)
    with tempfile.NamedTemporaryFile('w',dir=CONFIG,delete=False) as f:
        json.dump(value.model_dump(),f);name=f.name
    old=backup_settings()
    os.chmod(name,0o600);os.replace(name,BACKUP_FILE)
    if old!=value.model_dump():write_schedule({'next':__import__('time').time()+value.schedule_hours*3600 if value.schedule_hours else None,'state':'configured'})
    return {'ok':True}

@router.post('/backup/run')
def backup_run():
    import secrets
    config=backup_settings()
    if not config:fail('Configure o destino do backup.')
    key=config['connection']
    with LOCK:session=SESSION.get(key)
    if not session or not session.get('writable'):fail('Conecte o bucket com permissão de escrita.')
    when=datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')+'-'+secrets.token_hex(3)
    prefix=root_path(config['prefix'])
    keyjob=secrets.token_hex(12)
    with JOB_LOCK:
        if any(x.get('backup') and x['state'] in ('queued','running') for x in JOBS.values()):fail('Já existe um backup em andamento.',409)
        if sum(x['state'] in ('queued','running') for x in JOBS.values())>=4:fail('Há transferências em andamento.',429)
        JOBS[keyjob]={'backup':True,'id':keyjob,'state':'queued','name':'Backup '+when,'size':None,'current':''}
    def work():
        with JOB_LOCK:JOBS[keyjob]['state']='running'
        try:
            for folder in dict.fromkeys(config['libraries']):
                if folder not in LIBRARY_NAMES:raise RuntimeError()
                source=local_library(folder)
                destination='/'.join(x for x in (prefix,when,LIBRARY_NAMES[folder]) if x)
                with JOB_LOCK:JOBS[keyjob]['current']=folder
                # A new timestamped prefix, never sync and never replace an older backup.
                run_copy(['copy',str(source),target(session,destination),'--config',session['config'],'--immutable','--skip-links','--create-empty-src-dirs',
                          '--exclude','.*','--contimeout','10s','--timeout','60s','--retries','1'],session['env'])
            # Publish the completion marker only once all libraries copied successfully.
            manifest=json.dumps({'version':when,'libraries':config['libraries'],'completed':True}).encode()
            command_for(session,'rcat',target(session,'/'.join(x for x in (prefix,when,'tribo-backup.json') if x)),'--immutable','--size',str(len(manifest)),stdin=manifest)
            with JOB_LOCK:JOBS[keyjob]['state']='done'
            schedule_finished(config,'done')
        except (RuntimeError,OSError,subprocess.SubprocessError,HTTPException):
            with JOB_LOCK:JOBS[keyjob]['state']='failed'
            schedule_finished(config,'failed')
    threading.Thread(target=work,daemon=True).start()
    return {'id':keyjob,'state':'queued','name':'Backup '+when}


# Persist only scheduling metadata, never credentials. An unavailable connection
# is reported and retried when the user reconnects; no browser must stay open.
SCHEDULE_LOCK=threading.RLock()
def schedule_status():
    try:return json.loads((CONFIG/'backup-schedule.json').read_text())
    except (OSError,ValueError):return {'state':'inactive','next':None}

def write_private(path,data):
    CONFIG.mkdir(parents=True,mode=0o700,exist_ok=True)
    CONFIG.chmod(0o700)
    with tempfile.NamedTemporaryFile('w',dir=CONFIG,delete=False) as f:
        json.dump(data,f);name=f.name
    os.chmod(name,0o600);os.replace(name,path)

def write_schedule(data):
    with SCHEDULE_LOCK:write_private(CONFIG/'backup-schedule.json',data)

def scheduled_session(config):
    if not config.get('remember'):return None
    path=CONFIG/'backup-credential.json'
    try:
        st=path.lstat()
        if path.is_symlink() or st.st_uid!=os.geteuid() or st.st_mode & 0o077:return None
        row=json.loads(path.read_text())
        if row['connection']!=config['connection']:return None
        session=row['session']
        if session['config']!='/dev/null' or session['env'].get('RCLONE_CONFIG_PAJE_TYPE')!='s3' or not session['writable']:return None
        return session
    except (OSError,ValueError,KeyError,TypeError):return None

def schedule_finished(config,state):
    import time
    if backup_settings()!=config:return
    hours=config.get('schedule_hours',0)
    write_schedule({'state':state,'last':time.time(),'next':time.time()+(hours*3600 if state=='done' else 300) if hours else None})

def schedule_tick():
    import time
    config=backup_settings()
    if not config or not config.get('schedule_hours'):return
    status=schedule_status()
    if (status.get('next') or 0)>time.time():return
    with LOCK:
        session=SESSION.get(config['connection'])
        if not session:
            session=scheduled_session(config)
            if session:SESSION[config['connection']]=session
    if not session or not session.get('writable'):
        if status.get('state')!='waiting_connection':write_schedule({**status,'state':'waiting_connection'})
        return
    with JOB_LOCK:
        if any(x.get('backup') and x['state'] in ('queued','running') for x in JOBS.values()):return
    try:backup_run()
    except HTTPException:pass

@router.on_event('startup')
async def start_scheduler():
    import asyncio
    global scheduler
    async def loop():
        while True:
            try:await asyncio.to_thread(schedule_tick)
            except Exception:pass
            await asyncio.sleep(30)
    scheduler=asyncio.create_task(loop())

@router.on_event('shutdown')
async def stop_scheduler():
    if globals().get('scheduler'):scheduler.cancel()

VERSION=re.compile(r'^[0-9]{8}T[0-9]{6}Z-[a-f0-9]{6}$')
def backup_destination():
    config=backup_settings()
    if not config:fail('Configure o destino do backup.')
    with LOCK:
        session=SESSION.get(config['connection']) or scheduled_session(config)
        if session:SESSION[config['connection']]=session
    if not session:fail('Conecte novamente o bucket de backup.',409)
    return config,session

def snapshot_path(config,version):
    if not VERSION.fullmatch(version):fail('Versão de backup inválida.')
    return '/'.join(x for x in (root_path(config['prefix']),version) if x)

def snapshot_manifest(config,session,version):
    path=snapshot_path(config,version)
    try:
        raw=command_for(session,'cat',target(session,path+'/tribo-backup.json'),'--count','8192')
        manifest=json.loads(raw)
        if manifest.get('version')!=version or manifest.get('completed') is not True or not isinstance(manifest.get('libraries'),list) or not all(x in LIBRARY_NAMES for x in manifest['libraries']):raise ValueError()
    except (HTTPException,ValueError,AttributeError):fail('Backup incompleto ou sem manifesto.',409)
    return manifest

@router.get('/backup/versions')
def backup_versions():
    config,session=backup_destination()
    entries=list_remote(session,root_path(config['prefix']))
    return {'versions':sorted([x['Name'] for x in entries if x.get('IsDir') and VERSION.fullmatch(x.get('Name',''))],reverse=True)}

@router.get('/backup/versions/{version}')
def backup_version(version:str):
    config,session=backup_destination()
    return snapshot_manifest(config,session,version)

class RestoreConfig(BaseModel):
    version:str=Field(max_length=32)
    libraries:list[BackupLibrary]=Field(min_length=1,max_length=6)
    confirm:bool=False

@router.post('/backup/restore')
def backup_restore(value:RestoreConfig):
    import secrets
    if not value.confirm:fail('Confirme a restauração.')
    config,session=backup_destination()
    manifest=snapshot_manifest(config,session,value.version)
    if not set(value.libraries)<=set(manifest['libraries']):fail('Biblioteca não pertence a este backup.')
    keyjob=secrets.token_hex(12)
    with JOB_LOCK:
        if sum(x['state'] in ('queued','running') for x in JOBS.values())>=4:fail('Há transferências em andamento.',429)
        JOBS[keyjob]={'id':keyjob,'state':'queued','name':'Restauração '+value.version,'size':None,'current':''}
    def work():
        with JOB_LOCK:JOBS[keyjob]['state']='running'
        try:
            for folder in dict.fromkeys(value.libraries):
                # Use a unique recovery directory in each library; never overwrite live files.
                root=local_library(folder)
                destination=Path(tempfile.mkdtemp(prefix='Restaurado-'+value.version+'-',dir=root))
                with JOB_LOCK:JOBS[keyjob]['current']=folder
                source=snapshot_path(config,value.version)+'/'+LIBRARY_NAMES[folder]
                run_copy(['copy',target(session,source),str(destination),'--config',session['config'],'--immutable','--skip-links','--exclude','.*','--contimeout','10s','--timeout','60s','--retries','1'],session['env'])
            with JOB_LOCK:JOBS[keyjob]['state']='done'
        except (RuntimeError,OSError,subprocess.SubprocessError,HTTPException):
            with JOB_LOCK:JOBS[keyjob]['state']='failed'
    threading.Thread(target=work,daemon=True).start()
    return {'id':keyjob,'state':'queued'}

@router.get('/mtp')
def mtp_devices():
    """Enumerate USB MTP devices without opening or modifying their storage."""
    exe=Path('/usr/local/bin/simple-mtpfs')
    env={'PATH':'/usr/local/bin:/usr/bin:/bin','HOME':str(HOME),'LANG':'C'}
    if not exe.is_file():
        prefix=Path('/mnt/saci-apps/runtime/mtp')
        exe=prefix/'simple-mtpfs'
        env['LD_LIBRARY_PATH']=str(prefix)+':/usr/local/lib'
    if not exe.is_file():return {'available':False,'devices':[]}
    try:
        result=subprocess.run([str(exe),'--list-devices'],env=env,capture_output=True,text=True,timeout=6)
        rows=[]
        for line in result.stdout.splitlines():
            if match:=re.match(r'^\s*(\d+)\s*:\s*(.{1,160})\s*$',line):
                rows.append({'id':int(match[1]),'label':match[2]})
        diag=(result.stdout+' '+result.stderr).lower()
        reason='permission' if 'permission denied' in diag or 'access denied' in diag else 'dependency' if 'shared object' in diag or 'ld-elf' in diag else 'locked_or_unavailable'
        return {'available':True,'devices':rows,'state':'detected' if rows else reason,'returncode':result.returncode}
    except (OSError,subprocess.SubprocessError):return {'available':True,'devices':[],'state':'unavailable'}
