import { escapeHtml } from '../services/Formatters.js';
import { getTriboSelectModal } from '/paje-ui/js/components/TriboSelect.js';
const API='http://127.0.0.1:8000/api/apps/service-workspace.files/remotos';
const PROVIDERS=[
 ['s3','Amazon S3 / compatível','package'],['sftp','SFTP / SSH','terminal'],['smb','SMB / Windows','desktop'],
 ['webdav','WebDAV','share'],['ftps','FTP seguro (FTPS)','upload'],['mega','MEGA','cloud'],
 ['drive','Google Drive','cloud'],['onedrive','Microsoft OneDrive','cloud'],['dropbox','Dropbox','cloud'],
 ['box','Box','cloud'],['configured','Outra conexão rclone','config']
];
const LIBRARIES=[['Pictures','Imagens'],['Music','Músicas'],['Videos','Vídeos'],['Documents','Documentos'],['Books','Livros'],['Models3D','Modelos 3D']];
const cloud=new Set(['drive','onedrive','dropbox','box','configured']);
const connectionNames=new Map();
export const remoteLabel=id=>id==='0'.repeat(24)?'Bibliotecas locais S3':connectionNames.get(id)||'Conexão remota';
export const remoteProviderName=id=>PROVIDERS.find(p=>p[0]===id)?.[1]||id;
export async function remoteRequest(path='',method='GET',body=null){
 const r=await fetch(API+path,{credentials:'include',method,cache:'no-store',...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
 const data=await r.json();if(Array.isArray(data.connections))for(const c of data.connections)connectionNames.set(c.id,c.name);if(data.id&&data.name)connectionNames.set(data.id,data.name);if(!r.ok){
   const message=typeof data.detail==='string'?data.detail:data.detail?.message;
   throw new Error(message || 'Não foi possível acessar a conexão.',{cause:data.detail});
 }
 return data;
}
const field=(name,label,type='text',value='',extra='')=>'<label class="paje-label">'+escapeHtml(label)+'<input class="paje-input" name="'+name+'" type="'+type+'" value="'+escapeHtml(value)+'" '+extra+'></label>';
function mountProtocolPicker(connectionDialog) {
  const picker = getTriboSelectModal();
  const layer = document.createElement('dialog');
  layer.className = 'saci-protocol-layer';
  layer.setAttribute('aria-label', 'Protocolo ou serviço');
  document.body.append(layer);
  layer.append(picker);

  const observer = new MutationObserver(() => {
    if (picker.hasAttribute('open')) {
      if (connectionDialog.open && !layer.open) layer.showModal();
    } else if (layer.open) {
      layer.close();
    }
  });
  observer.observe(picker, {attributes: true, attributeFilter: ['open']});

  layer.addEventListener('cancel', event => {
    event.preventDefault();
    picker.close();
  });
  connectionDialog.addEventListener('close', () => {
    observer.disconnect();
    picker.close();
    if (layer.open) layer.close();
    document.body.append(picker);
    layer.remove();
  }, {once: true});
}

export function openRemoteDialog(existing=null){
 return new Promise(resolve=>{
  const modal=document.createElement('dialog');modal.className='saci-remote-dialog';
  modal.innerHTML='<header><span class="saci-dialog-icon"><paje-symbol name="share" size="22"></paje-symbol></span><div><h3>'+(existing?'Configurar conexão':'Adicionar armazenamento remoto')+'</h3><p>Escolha um serviço para acessar seus arquivos pelo Saci.</p></div></header><form autocomplete="off"><div class="remote-body"><div class="remote-fields">'+field('name','Nome da conexão','text',existing?.name||'','required maxlength="80"')+'<label class="paje-label">Protocolo ou serviço<select class="paje-input" name="provider">'+PROVIDERS.map(([key,label])=>'<option value="'+key+'" '+(key===(existing?.provider||'s3')?'selected':'')+'>'+escapeHtml(label)+'</option>').join('')+'</select></label><div id="remote-dynamic"></div><label class="remote-write"><input type="checkbox" name="writable" '+(existing?.writable?'checked':'')+'> Permitir criação, edição e exclusão de arquivos nesta conexão</label><div class="remote-notice"><paje-symbol name="secure" size="17"></paje-symbol><span>As credenciais ficam na sessão desta conta e não são gravadas no catálogo. Uma conexão salva no catálogo pode exigir nova autenticação após reiniciar.</span></div><p class="saci-remote-error" role="alert"></p></div></div><footer>'+(existing?'<button type="button" class="paje-btn paje-btn-ghost remote-remove">Remover conexão</button>':'')+'<span class="spacer"></span><button type="button" class="paje-btn paje-btn-ghost remote-cancel">Cancelar</button><button type="button" data-connect class="paje-btn paje-btn-primary">Conectar</button></footer></form>';
  const form=modal.querySelector('form'),provider=form.elements.provider, dynamic=modal.querySelector('#remote-dynamic'),error=modal.querySelector('.saci-remote-error');
  const connectButton=form.querySelector('[data-connect]');
  const trustNotice=document.createElement('section');
  trustNotice.className='saci-remote-notice saci-ssh-trust';
  trustNotice.hidden=true;
  trustNotice.tabIndex=-1;
  error.before(trustNotice);
  let confirmation=null;
  const clearTrust=()=>{
   confirmation=null;
   trustNotice.hidden=true;
   trustNotice.replaceChildren();
   connectButton.textContent='Conectar';
  };
  const offerTrust=(detail,data)=>{
   confirmation={token:detail.token,host:data.host,port:data.port||22};
   const title=document.createElement('strong');
   title.textContent='Primeira conexão SSH';
   const description=document.createElement('p');
   description.textContent='Confira a impressão digital de '+detail.host+':'+detail.port+' antes de confiar. A chave será usada nas próximas conexões.';
   const list=document.createElement('ul');
   for(const key of detail.keys){
    const line=document.createElement('li');
    const fingerprint=document.createElement('code');
    fingerprint.textContent=key.algorithm+' '+key.fingerprint;
    line.append(fingerprint);
    list.append(line);
   }
   trustNotice.replaceChildren(title,description,list);
   trustNotice.hidden=false;
   connectButton.textContent='Confiar e conectar';
   trustNotice.focus();
  };
  let initial=true;
  const render=()=>{
   clearTrust();
   const v=provider.value, old=initial&&existing?.provider===v?existing:{};
   if(v==='s3') dynamic.innerHTML=field('bucket','Bucket','text',old?.bucket||'','required')+field('region','Região AWS','text',old?.region||'us-east-1')+field('endpoint','Endpoint HTTPS (opcional, para S3 compatível)','url',old?.endpoint||'')+field('prefix','Prefixo dentro do bucket','text',old?.prefix||'')+field('access_key','Access Key ID','password','','required autocomplete="off"')+field('secret_key','Secret Access Key','password','','required autocomplete="off"')+field('session_token','Token de sessão (opcional)','password','','autocomplete="off"')+'<fieldset class="remote-libraries"><legend>Bibliotecas vinculadas (opcional)</legend><p>A seleção direciona atalhos para o bucket; os arquivos locais permanecem no Workspace. Não há sincronização automática.</p>'+LIBRARIES.map(([k,l])=>'<label><input type="checkbox" name="library" value="'+k+'" '+(old?.libraries?.includes(k)?'checked':'')+'> '+l+'</label>').join('')+'</fieldset>';
   else if(['sftp','smb','ftps'].includes(v)) dynamic.innerHTML=field('host','Servidor','text',old?.host||'','required')+field('port','Porta','number',old?.port||({sftp:22,smb:445,ftps:21}[v]))+field('username','Usuário','text',old?.username||'','required')+field('password','Senha','password','',old?.connected&&v==='sftp'?'autocomplete="current-password" placeholder="Usar senha da sessão"':'autocomplete="current-password"')+field('prefix',v==='smb'?'Compartilhamento / pasta':'Pasta remota','text',old?.prefix||'')+(v==='sftp'?'<details><summary>Informar chave SSH manualmente</summary><label class="paje-label">Chave pública do servidor<textarea name="known_hosts" class="paje-input" rows="3" placeholder="ssh-ed25519 AAAA…"></textarea></label></details>':v==='smb'?field('domain','Domínio','text',old?.domain||'WORKGROUP'):'<p>Conexão FTP com TLS; a senha não é enviada por FTP sem criptografia.</p>');
   else if(v==='webdav')dynamic.innerHTML=field('endpoint','Servidor WebDAV HTTPS','url',old?.endpoint||'','required')+field('username','Usuário','text',old?.username||'')+field('password','Senha','password','','autocomplete="current-password"')+field('prefix','Pasta remota','text',old?.prefix||'');
   else if(v==='mega')dynamic.innerHTML=field('username','E-mail da conta','email',old?.username||'','required')+field('password','Senha','password','','required autocomplete="current-password"')+field('prefix','Pasta remota','text',old?.prefix||'');
   else if(cloud.has(v))dynamic.innerHTML='<p>Utilize uma conta já autorizada no rclone da sua conta local. A autorização OAuth do provedor é feita separadamente.</p>'+field('configured','Nome da conexão rclone','text',old?.configured||'','required')+field('prefix','Pasta remota','text',old?.prefix||'');
   if(['s3','webdav','ftps'].includes(v))dynamic.insertAdjacentHTML('beforeend','<label class="paje-label">Certificado CA personalizado (opcional)<textarea name="ca_pem" class="paje-input" rows="2" placeholder="Cole o certificado PEM"></textarea></label>');
   remoteRequest('/lab-trust').then(trust=>{
      if(provider.value!==v)return;
      const key=v==='sftp'?'known_hosts':'ca_pem', sample=trust.connections?.[v];
      if(!sample&&!trust[key])return;
      const b=document.createElement('button');b.type='button';b.className='paje-btn paje-btn-ghost';
      b.textContent=sample?'Preencher conexão de teste (VM)':'Usar confiança do laboratório (VM)';
      b.onclick=()=>{
        if(sample)for(const [name,value] of Object.entries(sample)){const field=form.elements[name];if(field){if(field.type==='checkbox')field.checked=Boolean(value);else field.value=value}}
        const field=dynamic.querySelector('[name="'+key+'"]');if(field&&trust[key])field.value=trust[key];
      };
      dynamic.append(b);
    }).catch(()=>{});

   initial=false;
  };
  render();provider.onchange=render;
  form.addEventListener('input',event=>{
   if(['host','port','known_hosts'].includes(event.target.name))clearTrust();
  });
  form.onsubmit=e=>e.preventDefault();
  connectButton.onclick=async()=>{
   if(!form.reportValidity())return;
   connectButton.disabled=true;
   connectButton.textContent='Conectando…';
   error.textContent='';
   const fd=new FormData(form), data={};
   for(const [k,v] of fd)if(k!=='library'&&!['ca_upload','known_hosts_upload'].includes(k))data[k]=k==='port'?Number(v||0):v;
   data.libraries=fd.getAll('library');
   data.writable=form.elements.writable.checked;
   if(confirmation&&data.provider==='sftp'&&confirmation.host===data.host&&confirmation.port===(data.port||22)){
    data.ssh_trust_token=confirmation.token;
   }
   try{
    const result=await remoteRequest(existing?'/'+existing.id+'/connect':'','POST',data);
    resolve(result);
    modal.close();
   }catch(e){
    if(!modal.open)return;
    clearTrust();
    if(e.cause?.code==='ssh_host_key_confirmation'&&provider.value==='sftp'&&
       form.elements.host.value===data.host&&Number(form.elements.port.value||22)===(data.port||22)){
     offerTrust(e.cause,data);
    }else error.textContent=e.message;
   }finally{
    connectButton.disabled=false;
   }
  };
  modal.querySelector('.remote-cancel').onclick=()=>modal.close();
  const remove=modal.querySelector('.remote-remove');if(remove)remove.onclick=async()=>{
   if(remove.dataset.confirm!=='true'){remove.textContent='Confirmar remoção da conexão';remove.dataset.confirm='true';return}
   try{await remoteRequest('/'+existing.id,'DELETE');resolve({removed:true});modal.close()}catch(e){error.textContent=e.message}
  };
  mountProtocolPicker(modal);
  modal.addEventListener('close',()=>{
   clearTrust();
   for(const input of form.querySelectorAll('input[type=password]'))input.value='';
   modal.remove();
   resolve(null);
  },{once:true});document.body.append(modal);modal.showModal();
 });
}

export async function openBackupDialog(){
 const data=await remoteRequest('/backup');
 const policy=await remoteRequest('/storage-policy');
 const d=document.createElement('dialog');d.className='saci-remote-dialog';
 const saved=data.configuration;
 d.innerHTML='<header><span class="saci-dialog-icon"><paje-symbol name="archive" size="22"></paje-symbol></span><div><h3>Backup S3</h3><p>Bibliotecas locais, cópias versionadas e destino remoto.</p></div></header><form autocomplete="off"><div class="remote-body"><div class="remote-fields"><div class="remote-notice"><paje-symbol name="secure" size="18"></paje-symbol><span>Cópia sem exclusão. Cada execução cria um novo prefixo de backup. Downloads, Projetos e Área de Trabalho não são incluídos.</span></div><label class="paje-label">Bucket S3 de destino<select class="paje-input" name="connection" required><option value="">Selecione uma conexão S3</option>'+data.connections.map(c=>'<option value="'+escapeHtml(c.id)+'" '+(saved?.connection===c.id?'selected':'')+'>'+escapeHtml(c.name+' · '+(c.writable?'Escrita':'Somente leitura'))+'</option>').join('')+'</select></label>'+field('prefix','Prefixo dos backups','text',saved?.prefix||'backups')+'<fieldset class="remote-libraries"><legend>Bibliotecas do backup</legend>'+LIBRARIES.map(([key,label])=>'<label><input type="checkbox" name="library" value="'+key+'" '+(saved?.libraries?.includes(key)?'checked':'')+'> '+label+'</label>').join('')+'</fieldset><label class="paje-label">Agendamento<select name="schedule_hours" class="paje-input">'+[[0,'Somente manual'],[1,'A cada hora'],[6,'A cada 6 horas'],[12,'A cada 12 horas'],[24,'Diário'],[168,'Semanal'],[720,'A cada 30 dias']].map(([n,label])=>'<option value="'+n+'" '+(Number(saved?.schedule_hours||0)===n?'selected':'')+'>'+label+'</option>').join('')+'</select></label><p>O agendamento funciona sem a janela aberta. Por padrão, reconecte o bucket após reiniciar.</p><label class="remote-write"><input type="checkbox" name="remember" '+(saved?.remember?'checked':'')+'> Permitir backup após reiniciar (guardar credencial S3 em arquivo privado da conta, sem criptografia adicional)</label><p>Use uma chave restrita ao bucket de backup.</p><section class="storage-policy"><h4>Compactação local</h4><p>Política: LZ4 nos datasets ZFS dedicados. O filesystem atual informa a disponibilidade real.</p>'+policy.libraries.map(x=>'<div><span>'+escapeHtml(LIBRARIES.find(r=>r[0]===x.folder)?.[1]||x.folder)+'</span><strong>'+escapeHtml(x.filesystem.toUpperCase()+' · '+(x.compression==='unavailable'?'Sem compactação nativa':x.compression))+'</strong></div>').join('')+'</section><p class="saci-remote-error" role="alert"></p><p class="backup-progress" role="status"></p></div></div><footer><button type="button" class="paje-btn paje-btn-ghost" data-close>Fechar</button><span class="spacer"></span><button type="button" class="paje-btn paje-btn-ghost" data-restore>Restaurar</button><button type="button" class="paje-btn paje-btn-ghost" data-save>Salvar configuração</button><button type="button" class="paje-btn paje-btn-primary" data-run>Executar backup</button></footer></form>';
 const form=d.querySelector('form'),err=d.querySelector('.saci-remote-error'),status=d.querySelector('.backup-progress');
 form.onsubmit=e=>e.preventDefault();
 const showSchedule=s=>{if(!s)return;status.textContent=s.state==='waiting_connection'?'Backup aguardando conexão autenticada.':s.next?'Próximo backup: '+new Date(s.next*1000).toLocaleString():'Agendamento manual.'};
 showSchedule(data.schedule);
 d.querySelector('[data-restore]').onclick=async()=>{try{await openRestoreDialog()}catch(e){err.textContent=e.message}};
 async function save(){
   const fd=new FormData(form);const libraries=fd.getAll('library'),connection=fd.get('connection');
   if(!connection||!libraries.length)throw Error('Selecione um bucket e pelo menos uma biblioteca.');
   return remoteRequest('/backup','POST',{connection,libraries,prefix:fd.get('prefix'),schedule_hours:Number(fd.get('schedule_hours')),remember:fd.has('remember')});
 }
 d.querySelector('[data-save]').onclick=async()=>{try{await save();showSchedule((await remoteRequest('/backup')).schedule);err.textContent=''}catch(e){err.textContent=e.message}};
 d.querySelector('[data-run]').onclick=async()=>{
   const b=d.querySelector('[data-run]');
   if(b.dataset.confirm!=='true'){b.textContent='Confirmar e copiar';b.dataset.confirm='true';status.textContent='Os arquivos selecionados serão enviados ao bucket remoto.';return}
   b.disabled=true;err.textContent='';
   try{await save();const job=await remoteRequest('/backup/run','POST',{});status.textContent='Backup em andamento…';
    for(let i=0;i<310;i++){await new Promise(r=>setTimeout(r,2000));const current=await remoteRequest('/transfer/'+job.id);status.textContent=current.state==='done'?'Backup concluído: '+job.name:current.state==='failed'?'Backup não concluído.':'Copiando '+(current.current||'bibliotecas')+'…';if(['done','failed'].includes(current.state))break}
   }catch(e){err.textContent=e.message}
   finally{b.disabled=false;b.textContent='Executar backup';delete b.dataset.confirm}
 };
 d.querySelector('[data-close]').onclick=()=>d.close();
 d.addEventListener('close',()=>d.remove(),{once:true});document.body.append(d);d.showModal();
}

async function openRestoreDialog(){
 const data=await remoteRequest('/backup/versions');
 const d=document.createElement('dialog');d.className='saci-remote-dialog';
 d.innerHTML='<header><span class="saci-dialog-icon"><paje-symbol name="archive" size="22"></paje-symbol></span><div><h3>Restaurar backup S3</h3><p>Recupere os arquivos em uma pasta separada, sem substituir seus dados atuais.</p></div></header><form><div class="remote-body"><div class="remote-fields"><label class="paje-label">Versão<select class="paje-input" name="version"><option value="">Selecione uma versão</option>'+data.versions.map(v=>'<option value="'+escapeHtml(v)+'">'+escapeHtml(v)+'</option>').join('')+'</select></label><fieldset class="remote-libraries"><legend>Bibliotecas disponíveis</legend><div data-libraries>Selecione uma versão concluída.</div></fieldset><p class="remote-notice">Cada biblioteca será restaurada em uma pasta Restaurado-… dentro da própria biblioteca. Nenhum arquivo original será sobrescrito.</p><p class="saci-remote-error" role="alert"></p><p class="backup-progress" role="status"></p></div></div><footer><button type="button" class="paje-btn paje-btn-ghost" data-close>Cancelar</button><span class="spacer"></span><button type="button" class="paje-btn paje-btn-primary" data-restore disabled>Restaurar</button></footer></form>';
 const form=d.querySelector('form'),error=d.querySelector('.saci-remote-error'),status=d.querySelector('.backup-progress'),button=d.querySelector('[data-restore]'),libraries=d.querySelector('[data-libraries]');
 form.onsubmit=e=>e.preventDefault();
 form.elements.version.onchange=async()=>{
   button.disabled=true;delete button.dataset.confirm;button.textContent='Restaurar';error.textContent='';status.textContent='';libraries.textContent='';
   const version=form.elements.version.value;if(!version)return;
   try{const m=await remoteRequest('/backup/versions/'+version);if(form.elements.version.value!==version)return;
     libraries.innerHTML=LIBRARIES.filter(([k])=>m.libraries.includes(k)).map(([k,l])=>'<label><input type="checkbox" name="library" value="'+k+'" checked> '+l+'</label>').join('');button.disabled=false;
   }catch(e){error.textContent=e.message}
 };
 button.onclick=async()=>{
   const fd=new FormData(form),selected=fd.getAll('library');if(!selected.length){error.textContent='Selecione pelo menos uma biblioteca.';return}
   if(!button.dataset.confirm){button.dataset.confirm='true';button.textContent='Confirmar restauração';return}
   button.disabled=true;
   try{const job=await remoteRequest('/backup/restore','POST',{version:fd.get('version'),libraries:selected,confirm:true});
     for(let i=0;i<310;i++){await new Promise(r=>setTimeout(r,2000));const x=await remoteRequest('/transfer/'+job.id);status.textContent=x.state==='done'?'Restauração concluída. Abra as pastas Restaurado-… nas bibliotecas.':x.state==='failed'?'Restauração incompleta; confira os arquivos recuperados.':'Restaurando '+(x.current||'arquivos')+'…';if(['done','failed'].includes(x.state))break}
   }catch(e){error.textContent=e.message}finally{button.disabled=false;delete button.dataset.confirm;button.textContent='Restaurar'}
 };
 form.onchange=()=>{delete button.dataset.confirm;button.textContent='Restaurar'};
 d.querySelector('[data-close]').onclick=()=>d.close();d.addEventListener('close',()=>d.remove(),{once:true});document.body.append(d);d.showModal();
}
