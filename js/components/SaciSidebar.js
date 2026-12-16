/**
 * Saci File Manager — <saci-sidebar>
 * Locais favoritos e indicador de armazenamento.
 */

import { PajeElement } from '../../../../paje-ui/js/core/PajeElement.js';
import { globalEventBus } from '../../../../paje-ui/js/core/EventBus.js';
import { openRemoteDialog, openBackupDialog, remoteRequest, remoteProviderName } from './SaciRemote.js';
import { SaciDialog } from './SaciDialog.js';
import { SaciContextMenu } from './SaciContextMenu.js';
import { workspaceFS } from '../services/WorkspaceFS.js';
import { formatBytes, escapeHtml } from '../services/Formatters.js';

/** Locais virtuais resolvidos pelo SaciApp, não pelo sistema de arquivos. */
const QUICK_PLACES = [
  { path: '', icon: 'home', label: 'Início' },
  { path: 'saci:recent', icon: 'clock', label: 'Recentes' },
  { path: 'saci:starred', icon: 'star', label: 'Favoritos' }
];

const USER_PLACES = [
  { path: 'Desktop', icon: 'desktop', label: 'Área de Trabalho' },
  { path: 'Documents', icon: 'document', label: 'Documentos' },
  { path: 'Downloads', icon: 'download', label: 'Downloads' },
  { path: 'Pictures', icon: 'image', label: 'Imagens' },
  { path: 'Music', icon: 'music', label: 'Músicas' },
  { path: 'Videos', icon: 'video', label: 'Vídeos' },
  { path: 'Books', icon: 'document', label: 'Livros' },
  { path: 'Models3D', icon: 'package', label: 'Modelos 3D' },
  { path: 'Projects', icon: 'code', label: 'Projetos' }
];

export class SaciSidebar extends PajeElement {
  constructor() {
    super();
    this.currentPath = '';
    this.collapsedSections = new Set();
  }

  render() {
    this.innerHTML = `
      <nav class="saci-sidebar-inner">
        ${this.sectionMarkup('quick', 'Acesso rápido', QUICK_PLACES)}
        <section class="saci-sidebar-section"><button class="saci-place" id="manage-tags"><paje-symbol name="filter" size="16"></paje-symbol><strong>Etiquetas</strong></button><div id="tag-shortcuts"></div></section>
        ${this.sectionMarkup('places', 'Locais', USER_PLACES)}
        <label class="saci-place saci-developer-toggle"><span>Modo desenvolvedor</span><input type="checkbox" role="switch" id="saci-developer" aria-label="Modo desenvolvedor"><span class="saci-switch-track" aria-hidden="true"></span></label>
        <button type="button" class="saci-place" id="saci-system" hidden><paje-symbol name="disk" size="17"></paje-symbol><span>/ (somente leitura)</span></button>

            <button type="button" class="saci-place" data-path=".Trash" data-droppable="true">
              <paje-symbol name="trash" size="17"></paje-symbol>
              <span class="saci-place-label">Lixeira</span>
              <span class="saci-badge" id="saci-trash-badge" hidden>0</span>
            </button>
        <section class="saci-sidebar-section saci-remote-section"><div class="saci-disks-heading"><span class="saci-section-header">Discos remotos <span id="saci-remote-count"></span></span><button type="button" class="saci-volume-action" id="saci-add-remote" title="Adicionar conexão remota" aria-label="Adicionar conexão remota"><paje-symbol name="plus" size="16"></paje-symbol></button></div><button type="button" id="saci-local-s3" class="saci-place saci-local-s3" title="Abrir bibliotecas locais pelo protocolo S3"><paje-symbol name="package" size="17"></paje-symbol><span class="saci-place-label">Bibliotecas locais S3</span><span class="saci-cloud-badge">S3</span></button><button type="button" class="saci-place" id="saci-backup"><paje-symbol name="archive" size="17"></paje-symbol><span class="saci-place-label">Backup S3</span></button><button type="button" class="saci-place" id="saci-mtp"><paje-symbol name="disk" size="17"></paje-symbol><span class="saci-place-label">Celulares USB (MTP)</span></button><div id="saci-remotes"></div></section>
        <section class="saci-sidebar-section saci-disks-section"><div class="saci-disks-heading"><span class="saci-section-header">Discos <span id="saci-volume-count"></span></span><button type="button" class="saci-volume-action" id="saci-refresh-volumes" title="Atualizar discos" aria-label="Atualizar discos"><paje-symbol name="refresh" size="16"></paje-symbol></button></div><div id="saci-volumes"></div></section>
      </nav>

      <footer class="saci-storage" id="saci-storage">
        <div class="saci-storage-head">
          <paje-symbol name="disk" size="16"></paje-symbol>
          <div>
            <strong>Armazenamento</strong>
            <span id="saci-storage-caption">Calculando…</span>
          </div>
        </div>
        <div class="saci-storage-track"><div class="saci-storage-fill" id="saci-storage-fill"></div></div>
      </footer>
    `;
  }

  sectionMarkup(id, title, places) {
    return `
      <section class="saci-sidebar-section" data-section="${id}">
        <button type="button" class="saci-section-header" data-toggle-section="${id}">
          <span class="saci-section-caret">▾</span>
          <span>${title}</span>
        </button>
        <div class="saci-section-body">
          ${places.map(place => `
            <button type="button" class="saci-place" data-path="${escapeHtml(place.path)}"
                    ${place.path.startsWith('saci:') ? '' : 'data-droppable="true"'}>
              <paje-symbol name="${place.icon}" size="17"></paje-symbol>
              <span class="saci-place-label">${escapeHtml(place.label)}</span>
            </button>
          `).join('')}
        </div>
      </section>
    `;
  }

  /* ------------------------- arrastar e soltar ------------------------- */

  bindDropTargets(elements) {
    elements.forEach(element => {
      this.listen(element, 'dragover', (event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        element.classList.add('is-drop-target');
      });
      this.listen(element, 'dragleave', () => element.classList.remove('is-drop-target'));
      this.listen(element, 'drop', (event) => {
        event.preventDefault();
        element.classList.remove('is-drop-target');

        try {
          const paths = JSON.parse(event.dataTransfer.getData('application/x-saci-items') || '[]');
          if (!paths.length) return;

          const destination = element.dataset.path;
          if (destination === '.Trash') {
            globalEventBus.emit('saci:trash-items', { paths });
          } else {
            globalEventBus.emit('saci:move-items', { paths, destination });
          }
        } catch {
          /* payload inválido */
        }
      });
    });
  }

  /* ------------------------------ estado ------------------------------ */

  syncActive() {
    this.querySelectorAll('.saci-place[data-path]').forEach(place => {
      place.classList.toggle('is-active', (place.dataset.remotePath||place.dataset.path) === this.currentPath);
    });
    this.selectedVolume=this.currentPath.startsWith('@volumes/')?this.currentPath.split('/')[1]:null;
    this.syncVolumeSelection();
  }

  syncVolumeSelection() {
    this.querySelectorAll('.saci-volume').forEach(row=>{
      const selected=this.selectedVolume===row.dataset.device;
      row.classList.toggle('is-selected',selected);
      row.querySelector('.saci-volume-head')?.setAttribute('aria-pressed',String(selected));
    });
  }

  async refreshVolumes() {
    const host=this.querySelector('#saci-volumes');
    if (!host) return;
    const request=async value=>{
      const response=await fetch('http://127.0.0.1:8000/api/volumes',value?{
        credentials:'include',method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(value)
      }:{credentials:'include',cache:'no-store'});
      const data=await response.json();
      if(!response.ok)throw Error(data.detail||'Falha ao acessar discos.');
      // Optional read-only inventory gives the exact GPT type when the basic
      // volume service lacks a format detector. It does not grant mount rights.
      if(Array.isArray(data) && response.headers.get('X-Tribo-Storage-Manager')==='discos'){
        try{
          const r=await fetch('http://127.0.0.1:8000/api/apps/discos/inventory',{credentials:'include',cache:'no-store'});
          if(r.ok){const catalog=await r.json();const byDevice=new Map(catalog.disks.flatMap(d=>d.partitions.map(p=>[p.device,p])));
            for(const v of data){const p=byDevice.get(v.device);if(p?.filesystem&&(!v.filesystem||v.filesystem==='ext2fs'&&['ext2','ext3','ext4'].includes(p.filesystem)))v.format=p.filesystem;}
          }
        }catch{/* The file manager must still run without the disk utility. */}
      }
      return data;
    };
    const draw=volumes=>{
      const signature=JSON.stringify(volumes);
      if(host.dataset.signature===signature)return;
      host.dataset.signature=signature;
      const count=this.querySelector("#saci-volume-count");if(count)count.textContent="("+volumes.length+")";
      const previousScroll=host.scrollTop;
      host.replaceChildren();
      const formats={msdosfs:'FAT / FAT32',ntfs:'NTFS',exfat:'exFAT',ufs:'UFS',ext2fs:'EXT2 / EXT3 / EXT4',ext2:'EXT2',ext3:'EXT3',ext4:'EXT4',apfs:'APFS',hfs:'HFS+',xfs:'XFS',btrfs:'Btrfs',befs:'BeFS',zfs:'ZFS',cd9660:'ISO 9660',udf:'UDF',mtp:'MTP · USB'};
      for(const volume of volumes) {
        const supported=volume.supported ?? Boolean(volume.filesystem);
        const row=document.createElement('article');row.className='saci-volume';const fs=volume.format||volume.filesystem||'unknown';row.dataset.filesystem=fs;row.dataset.device=volume.device;
        const name=document.createElement('button');name.type='button';name.className='saci-volume-head';
        name.innerHTML='<paje-symbol name="disk" size="20"></paje-symbol><div><strong></strong><span></span></div>';
        name.querySelector('strong').textContent=volume.label;
        name.querySelector('span').textContent=(formats[fs]||(fs==='unknown'?'Formato desconhecido':fs))+' · '+(volume.mount?'Montado':supported?'Disponível':'Sem driver');
        name.title=volume.mount||volume.device;
        name.onclick=async()=>{
          this.selectedVolume=volume.device;this.syncVolumeSelection();
          if(volume.mount&&volume.managed)globalEventBus.emit('saci:navigate','@volumes/'+volume.device);
          else if(supported&&!volume.mount){
            const updated=await act({action:'mount',device:volume.device});
            if(updated?.some(v=>v.device===volume.device&&v.mount&&v.managed))globalEventBus.emit('saci:navigate','@volumes/'+volume.device);
          }
        };
        const header=document.createElement('div');header.className='saci-volume-toolbar';header.append(name);row.append(header);
        if(volume.size){
          const caption=document.createElement('span');caption.className='saci-volume-caption';
          caption.textContent=volume.free==null?formatBytes(volume.size):formatBytes(volume.free)+' livres de '+formatBytes(volume.size);row.append(caption);
          if(volume.free!=null){const track=document.createElement('div');track.className='saci-storage-track';const fill=document.createElement('div');fill.className='saci-storage-fill';fill.style.width=Math.max(0,Math.min(100,100*(1-volume.free/volume.size)))+'%';track.append(fill);row.append(track);}
        }
        const actions=document.createElement('div');actions.className='saci-volume-actions';
        const mount=document.createElement('button');mount.type='button';mount.className='saci-volume-action';
        mount.title=mount.ariaLabel=volume.mount?'Desmontar disco':'Montar disco';
        mount.innerHTML=volume.mount?'<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="m12 5 7 10H5zM5 19h14"/></svg>':'<paje-symbol name="download" size="15"></paje-symbol>';
        mount.disabled=!supported||(Boolean(volume.mount)&&!volume.managed);
        mount.onclick=async()=>{
          if(volume.mount){
            const confirmed=await SaciDialog.confirm({title:'Desmontar disco?',message:'Deseja desmontar o disco “'+volume.label+'”? Feche os arquivos abertos antes de removê-lo.',confirmText:'Desmontar',icon:'disk'});
            if(!confirmed)return;
            const updated=await act({action:'unmount',device:volume.device});
            if(updated?.some(v=>v.device===volume.device&&!v.mount)){
              this.selectedVolume=null;
              if(this.currentPath==='@volumes/'+volume.device||this.currentPath.startsWith('@volumes/'+volume.device+'/'))globalEventBus.emit('saci:navigate','');
              this.syncVolumeSelection();
            }
          }else{
            this.selectedVolume=volume.device;this.syncVolumeSelection();
            await act({action:'mount',device:volume.device});
          }
        };
        const prefs=document.createElement('button');prefs.type='button';prefs.className='saci-volume-action';
        prefs.title=prefs.ariaLabel='Configurações do disco';prefs.innerHTML='<paje-symbol name="config" size="15"></paje-symbol>';
        prefs.disabled=volume.filesystem==='mtp';
        prefs.onclick=async()=>{
          const value=await SaciDialog.volume(volume,formats[fs]||(fs==='unknown'?'Formato desconhecido':fs));
          if(value)await act({action:'configure',device:volume.device,...value});
        };
        actions.append(mount,prefs);header.append(actions);host.append(row);
      }
      this.syncVolumeSelection();
      host.scrollTop=previousScroll;
      if(!volumes.length)host.textContent='Nenhum disco externo.';
    };
    const act=async value=>{if(this.volumeBusy)return;this.volumeBusy=true;try{delete host.dataset.signature;const updated=await request(value);draw(updated);return updated;}catch(error){const message=document.createElement('p');message.className='saci-volume-error';message.textContent=error.message;host.querySelector('.saci-volume-error')?.remove();host.append(message);}finally{this.volumeBusy=false;}};
    if(this.volumeBusy||document.querySelector('saci-dialog'))return;
    try {draw(await request());} catch {if(!host.children.length)host.textContent='Discos indisponíveis.';}
  }
  disconnectedCallback() {
    clearInterval(this.volumeTimer);
    super.disconnectedCallback();
  }
  async refreshRemotes() {
    const host=this.querySelector('#saci-remotes');if(!host)return;
    try{
      const data=await remoteRequest();const items=data.connections||[];
      const count=this.querySelector('#saci-remote-count');if(count)count.textContent='('+items.length+')';
      const signature=JSON.stringify(data);if(host.dataset.signature===signature)return;host.dataset.signature=signature;
      host.replaceChildren();
      for(const place of this.querySelectorAll('.saci-place[data-path]')){delete place.dataset.remotePath;place.querySelector('.saci-cloud-badge')?.remove();}
      const local=this.querySelector('#saci-local-s3');if(local)local.classList.toggle('is-connected',items.some(i=>i.local));
      for(const item of items){
        const card=document.createElement('article');card.className='saci-remote-card';card.dataset.provider=item.provider;
        const open=document.createElement('button');open.type='button';open.className='saci-volume-head';open.innerHTML='<paje-symbol name="disk" size="19"></paje-symbol><div><strong></strong><span></span></div>';
        open.querySelector('strong').textContent=item.name;open.querySelector('span').textContent=remoteProviderName(item.provider)+(item.connected?(item.writable?' · Escrita':' · Leitura'):' · Desconectado');
        const path='@remote/'+item.id;open.onclick=async()=>{if(item.connected)globalEventBus.emit('saci:navigate',path);else{const result=await openRemoteDialog(item);if(result?.connected){await this.refreshRemotes();globalEventBus.emit('saci:navigate','@remote/'+result.id)}}};
        const settings=document.createElement('button');settings.type='button';settings.className='saci-volume-action';settings.title=settings.ariaLabel='Configurar conexão';settings.innerHTML='<paje-symbol name="config" size="15"></paje-symbol>';
        settings.onclick=async()=>{if(item.local){await remoteRequest('/local/stop','POST',{});await this.refreshRemotes();globalEventBus.emit('saci:navigate','');return}const result=await openRemoteDialog(item);if(result)await this.refreshRemotes()};
        if(item.local){settings.title=settings.ariaLabel='Parar S3 local';settings.innerHTML='<paje-symbol name="stop" size="15"></paje-symbol>';}
        card.append(open,settings);host.append(card);
        if(item.connected&&item.provider==='s3')for(const folder of item.libraries||[]){
          const place=[...this.querySelectorAll('.saci-place[data-path]')].find(x=>x.dataset.path===folder);
          if(place){place.dataset.remotePath=path+'/'+({Pictures:'pictures',Music:'music',Videos:'videos',Documents:'documents',Books:'books',Models3D:'models-3d'}[folder]||folder);const badge=document.createElement('span');badge.className='saci-cloud-badge';badge.textContent='S3';badge.title='Biblioteca S3 vinculada; clique direito para abrir localmente';place.append(badge);}
        }
      }
      if(!items.length)host.textContent=data.available?'Nenhuma conexão.':'Componente de rede indisponível.';
      this.syncActive();
    }catch{if(!host.children.length)host.textContent='Conexões indisponíveis.';}
  }

  async refreshStatus() {
    const [usage, trashCount] = await Promise.all([workspaceFS.usage(), workspaceFS.trashCount()]);

    const caption = this.querySelector('#saci-storage-caption');
    const fill = this.querySelector('#saci-storage-fill');
    if (caption) caption.textContent = `${formatBytes(usage.free)} livres de ${formatBytes(usage.total)}`;
    if (fill) fill.style.width = `${Math.max(2, usage.percent)}%`;

    const badge = this.querySelector('#saci-trash-badge');
    if (badge) {
      badge.textContent = String(trashCount);
      badge.hidden = trashCount === 0;
    }
  }

  setupEvents() {
    this.querySelectorAll('.saci-place[data-path]').forEach(place => {
      this.listen(place, 'click', () => {
        globalEventBus.emit('saci:navigate', place.dataset.remotePath||place.dataset.path);
      });
      this.listen(place, 'contextmenu', (event) => {
        event.preventDefault();
        const path = place.dataset.remotePath||place.dataset.path;
        SaciContextMenu.open(event.clientX, event.clientY, [
          { label: 'Abrir', icon: 'chevron-right', action: () => globalEventBus.emit('saci:navigate', path) },
          { label: 'Abrir em nova aba', icon: 'plus', action: () => globalEventBus.emit('saci:tab-new', path) },
          ...(place.dataset.remotePath?[{label:'Abrir pasta local',icon:'folder',action:()=>globalEventBus.emit('saci:navigate',place.dataset.path)}]:[]),
          ...(path === '.Trash'
            ? [{ separator: true }, { label: 'Esvaziar a lixeira', icon: 'trash', danger: true, action: () => globalEventBus.emit('saci:empty-trash') }]
            : [])
        ]);
      });
    });

    this.querySelectorAll('[data-toggle-section]').forEach(header => {
      this.listen(header, 'click', () => {
        const id = header.dataset.toggleSection;
        const section = this.querySelector(`[data-section="${id}"]`);
        const collapsed = this.collapsedSections.has(id);

        if (collapsed) {
          this.collapsedSections.delete(id);
        } else {
          this.collapsedSections.add(id);
        }
        section?.classList.toggle('is-collapsed', !collapsed);
      });
    });

    this.bindDropTargets(this.querySelectorAll('.saci-place[data-droppable]'));

    globalEventBus.on('saci:location-changed', ({ path }) => {
      this.currentPath = path;
      this.syncActive();
    });

    globalEventBus.on('saci:fs-changed', () => {
      this.refreshStatus();
    });

    const developer=this.querySelector('#saci-developer'), system=this.querySelector('#saci-system');
    developer.checked=localStorage.getItem('saci.developer')==='true';
    system.hidden=!developer.checked;
    developer.onchange=()=>{localStorage.setItem('saci.developer',String(developer.checked));system.hidden=!developer.checked;};
    system.onclick=()=>{if(developer.checked)globalEventBus.emit('saci:navigate','@system');};
    this.querySelector('#saci-refresh-volumes').onclick=()=>this.refreshVolumes();
    this.refreshVolumes();
    this.refreshRemotes();
    this.querySelector('#saci-backup').onclick=()=>openBackupDialog().catch(async error=>{await SaciDialog.confirm({title:'Backup S3',message:error.message,confirmText:'OK',icon:'info'});});
    this.querySelector('#saci-local-s3').onclick=async()=>{
      const b=this.querySelector('#saci-local-s3');b.disabled=true;
      try{const item=await remoteRequest('/local/start','POST',{});await this.refreshRemotes();globalEventBus.emit('saci:navigate','@remote/'+item.id);}
      catch(error){await SaciDialog.confirm({title:'Armazenamento local S3',message:error.message,confirmText:'OK',icon:'info'});}
      finally{b.disabled=false;}
    };
    this.querySelector('#saci-mtp').onclick=async()=>{
      const button=this.querySelector('#saci-mtp');button.disabled=true;
      try{
        let mountedPhone=[];try{const r=await fetch('http://127.0.0.1:8000/api/volumes',{credentials:'include',cache:'no-store'});if(r.ok)mountedPhone=(await r.json()).filter(v=>v.filesystem==='mtp');}catch{}
        if(mountedPhone.length===1){
          const phone=mountedPhone[0];
          if(phone.mount){globalEventBus.emit('saci:navigate','@volumes/'+phone.device);return}
          const confirmed=await SaciDialog.confirm({title:'Abrir telefone MTP?',message:'O telefone será conectado em modo somente leitura para copiar arquivos para o Workspace.',confirmText:'Abrir',icon:'disk'});
          if(!confirmed)return;
          const result=await fetch('http://127.0.0.1:8000/api/volumes',{credentials:'include',method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'mount',device:phone.device})});
          const data=await result.json();if(!result.ok)throw Error(data.detail||'Falha ao conectar telefone.');
          await this.refreshVolumes();if(data.some(v=>v.device===phone.device&&v.mount))globalEventBus.emit('saci:navigate','@volumes/'+phone.device);return;
        }
        if(mountedPhone.length>1){await this.refreshVolumes();return}
        const response=await remoteRequest('/mtp');
        const d=document.createElement('dialog');d.className='saci-remote-dialog';
        d.innerHTML='<header><span class="saci-dialog-icon"><paje-symbol name="disk" size="22"></paje-symbol></span><div><h3>Celulares USB (MTP)</h3><p>Desbloqueie o telefone e selecione Transferência de arquivos.</p></div></header><div class="remote-body"><div class="remote-fields"><p data-state></p><div data-devices></div></div></div><footer><button type="button" class="paje-btn paje-btn-primary">Fechar</button></footer>';
        d.querySelector('[data-state]').textContent=response.devices?.length?'Dispositivos identificados. A montagem está disponível quando o serviço de volumes MTP estiver instalado.':response.state==='permission'?'O FreeBSD detectou restrição de permissão USB. É necessário configurar o serviço MTP.':response.state==='dependency'?'O driver MTP tem uma dependência ausente.':response.available?'Nenhum telefone acessível. Confirme a permissão de arquivos no aparelho e a conexão USB na VM.':'O componente MTP ainda não está instalado.';
        for(const device of response.devices||[]){const row=document.createElement('p');row.textContent=device.label;d.querySelector('[data-devices]').append(row);}
        d.querySelector('button').onclick=()=>d.close();d.addEventListener('close',()=>d.remove(),{once:true});document.body.append(d);d.showModal();
      }catch(e){await SaciDialog.confirm({title:'Celulares USB (MTP)',message:e.message,confirmText:'OK',icon:'info'})}finally{button.disabled=false}
    };
    this.querySelector('#saci-add-remote').onclick=async()=>{const result=await openRemoteDialog();if(result?.connected){await this.refreshRemotes();globalEventBus.emit('saci:navigate','@remote/'+result.id);}};
    this.listen(window,'focus',()=>this.refreshVolumes());
    this.volumeTimer=setInterval(()=>{if(!document.hidden)this.refreshVolumes();},5000);
    this.syncActive();
    this.refreshStatus();
  }
}

if (!customElements.get('saci-sidebar')) {
  customElements.define('saci-sidebar', SaciSidebar);
}
