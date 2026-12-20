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
import { saciState } from '../services/SaciState.js';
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
    this.collapsedSections = new Set(saciState.get('collapsedSidebarSections'));
    this.expandedSystemFolders = new Set(saciState.get('expandedSystemFolders'));
    this.expandedRemoteFolders = new Set();
    this.pendingRemoteConnections = new Map();
    this.remoteConnections = new Map();
  }

  render() {
    this.innerHTML = `
      <nav class="saci-sidebar-inner">
        ${this.sectionMarkup('quick', 'Acesso rápido', this.placeButtons(QUICK_PLACES))}
        ${this.sectionMarkup('tags', 'Etiquetas', '<div id="tag-shortcuts"></div>', {
          action: this.sectionAction('manage-tags', 'Gerenciar etiquetas', 'filter')
        })}
        ${this.sectionMarkup('collections', 'Coleções', '<div id="collection-shortcuts"></div>', {
          action: this.sectionAction('manage-collections', 'Gerenciar coleções', 'filter')
        })}
        ${this.sectionMarkup('places', 'Locais', this.placeButtons(USER_PLACES))}
        <label class="saci-place saci-developer-toggle"><span>Modo desenvolvedor</span><input type="checkbox" role="switch" id="saci-developer" aria-label="Modo desenvolvedor"><span class="saci-switch-track" aria-hidden="true"></span></label>
        <div id="saci-system" hidden></div>
        <button type="button" class="saci-place" data-path=".Trash" data-droppable="true">
          <paje-symbol name="trash" size="17"></paje-symbol>
          <span class="saci-place-label">Lixeira</span>
          <span class="saci-badge" id="saci-trash-badge" hidden>0</span>
        </button>
        ${this.sectionMarkup('remote', 'Discos remotos', `
          <button type="button" id="saci-local-s3" class="saci-place saci-local-s3" title="Abrir bibliotecas locais pelo protocolo S3"><paje-symbol name="package" size="17"></paje-symbol><span class="saci-place-label">Bibliotecas locais S3</span><span class="saci-cloud-badge">S3</span></button>
          <button type="button" class="saci-place" id="saci-backup"><paje-symbol name="archive" size="17"></paje-symbol><span class="saci-place-label">Backup S3</span></button>
          <button type="button" class="saci-place" id="saci-mtp"><paje-symbol name="disk" size="17"></paje-symbol><span class="saci-place-label">Celulares USB (MTP)</span></button>
          <div id="saci-remotes"></div>
        `, {
          countId: 'saci-remote-count',
          action: this.sectionAction('saci-add-remote', 'Adicionar conexão remota', 'plus')
        })}
        ${this.sectionMarkup('local', 'Discos locais', '<div id="saci-volumes"></div>', {
          countId: 'saci-volume-count',
          action: this.sectionAction('saci-refresh-volumes', 'Atualizar discos', 'refresh')
        })}
      </nav>

      <footer class="saci-storage" id="saci-storage">
        ${this.sectionMarkup('storage', 'Armazenamento', `
          <div class="saci-storage-head">
            <paje-symbol name="disk" size="16"></paje-symbol>
            <span id="saci-storage-caption">Calculando…</span>
          </div>
          <div class="saci-storage-track"><div class="saci-storage-fill" id="saci-storage-fill"></div></div>
        `)}
      </footer>
    `;
  }

  sectionMarkup(id, title, body, { countId, action = '' } = {}) {
    const collapsed = this.collapsedSections.has(id);
    return `
      <section class="saci-sidebar-section${collapsed ? ' is-collapsed' : ''}">
        <div class="saci-section-heading">
          <button type="button" class="saci-section-header" data-toggle-section="${id}"
                  aria-expanded="${!collapsed}" aria-controls="saci-section-${id}">
            <span class="saci-section-caret" aria-hidden="true">▾</span>
            <span>${title}</span>
            ${countId ? `<span id="${countId}"></span>` : ''}
          </button>
          ${action}
        </div>
        <div class="saci-section-body" id="saci-section-${id}">${body}</div>
      </section>
    `;
  }

  sectionAction(id, label, icon) {
    return `<button type="button" class="saci-volume-action" id="${id}" title="${label}" aria-label="${label}"><paje-symbol name="${icon}" size="16"></paje-symbol></button>`;
  }

  placeButtons(places) {
    return places.map(place => `
      <button type="button" class="saci-place" data-path="${escapeHtml(place.path)}"
              ${place.path.startsWith('saci:') ? '' : 'data-droppable="true"'}>
        <paje-symbol name="${place.icon}" size="17"></paje-symbol>
        <span class="saci-place-label">${escapeHtml(place.label)}</span>
      </button>
    `).join('');
  }

  renderTreeFolder({ path, name }, depth, remote = null) {
    const node = document.createElement('div');
    node.className = 'saci-tree-node';
    node.innerHTML = `
      <div class="saci-tree-row">
        <button type="button" class="saci-tree-caret" aria-expanded="false" aria-label="Subpastas de ${escapeHtml(name)}">▶</button>
        <button type="button" class="saci-tree-folder">
          <paje-symbol name="${depth === 0 ? 'disk' : 'folder'}" size="16"></paje-symbol>
          <span class="saci-tree-label">${escapeHtml(name)}</span>
        </button>
      </div>
    `;
    const row = node.firstElementChild;
    row.dataset.treePath = path;
    row.style.setProperty('--depth', depth);
    row.classList.toggle('is-active', this.currentPath === path);
    const folder = row.querySelector('.saci-tree-folder');
    folder.title = name;
    folder.onclick = remote ? () => this.openRemotePath(remote,path) : () => globalEventBus.emit('saci:navigate', path);
    this.bindTreeBranch(node, row.querySelector('.saci-tree-caret'), path, depth, remote);
    return node;
  }

  bindTreeBranch(node, caret, path, depth, remote) {
    const expanded = remote ? this.expandedRemoteFolders : this.expandedSystemFolders;
    const branch = document.createElement('div');
    branch.className = 'saci-tree-branch';
    branch.hidden = true;
    node.append(branch);
    let loaded = false, loading = false;
    const open = async () => {
      if (loaded || loading) return;
      loading = true;
      const status = document.createElement('p');
      status.className = 'saci-tree-status';
      status.style.setProperty('--depth', depth + 1);
      status.setAttribute('role', 'status');
      status.textContent = 'Carregando…';
      branch.replaceChildren(status);
      try {
        if (remote && !await this.ensureRemoteConnection(remote)) {
          status.textContent = 'Conexão necessária';
          return;
        }
        const entries = await workspaceFS.list(path, saciState.listOptions({ sortBy: 'name', sortOrder: 'asc' }));
        if (!branch.isConnected) return;
        const folders = entries.filter(entry => entry.type === 'dir');
        if (folders.length) {
          branch.replaceChildren(...folders.map(entry => this.renderTreeFolder(entry, depth + 1, remote)));
        } else {
          status.textContent = 'Sem subpastas';
        }
        loaded = true;
      } catch (error) {
        if (remote && ['sftp_session_required','sftp_authentication_required'].includes(error.cause?.code)) {
          remote.connected = false;
          remote.needsPassword = error.cause?.code === 'sftp_authentication_required';
        }
        status.textContent = error.message || 'Não foi possível listar as subpastas.';
        const retry = document.createElement('button');
        retry.className = 'saci-tree-retry';
        retry.type = 'button';
        retry.textContent = 'Tentar novamente';
        retry.onclick = open;
        status.append(' ', retry);
      } finally {
        loading = false;
      }
    };
    const update = () => {
      const visible = expanded.has(path);
      caret.setAttribute('aria-expanded', String(visible));
      branch.hidden = !visible;
      if (visible) open();
    };
    caret.onclick = () => {
      if (!expanded.delete(path)) expanded.add(path);
      if (!remote) saciState.set('expandedSystemFolders', [...expanded]);
      update();
    };
    if (expanded.has(path) && (!remote || remote.connected)) update();
  }

  async ensureRemoteConnection(item) {
    if (this.pendingRemoteConnections.has(item.id)) return this.pendingRemoteConnections.get(item.id);
    const connect = async () => {
      if (item.connected) return true;
      if (item.provider === 'sftp' && !item.needsPassword) {
        try {
          await remoteRequest('/'+item.id+'/resume', 'POST', {});
          item.connected = true;
          await this.refreshRemotes();
          return true;
        } catch (error) {
          if (error.cause?.code !== 'sftp_session_required') throw error;
        }
      }
      const result = await openRemoteDialog(item);
      if (!result) return false;
      await this.refreshRemotes();
      item.connected = Boolean(result.connected);
      return item.connected;
    };
    const pending = connect().finally(() => this.pendingRemoteConnections.delete(item.id));
    this.pendingRemoteConnections.set(item.id,pending);
    return pending;
  }

  async openRemotePath(item,path) {
    try {
      if (await this.ensureRemoteConnection(item)) globalEventBus.emit('saci:navigate',path);
    } catch (error) {
      await SaciDialog.confirm({title:'Acesso remoto',message:error.message,confirmText:'Fechar',icon:'info'});
    }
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
    this.querySelectorAll('[data-tree-path]').forEach(row => {
      row.classList.toggle('is-active', row.dataset.treePath === this.currentPath);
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
      this.remoteConnections = new Map(items.map(item => [item.id,item]));
      for(const place of this.querySelectorAll('.saci-place[data-path]')){delete place.dataset.remotePath;place.querySelector('.saci-cloud-badge')?.remove();}
      const local=this.querySelector('#saci-local-s3');if(local)local.classList.toggle('is-connected',items.some(i=>i.local));
      for(const item of items){
        const card=document.createElement('article');card.className='saci-remote-card';card.dataset.provider=item.provider;
        const open=document.createElement('button');open.type='button';open.className='saci-volume-head';open.innerHTML='<paje-symbol name="disk" size="19"></paje-symbol><div><strong></strong><span></span></div>';
        open.querySelector('strong').textContent=item.name;open.querySelector('span').textContent=remoteProviderName(item.provider)+(item.connected?(item.writable?' · Escrita':' · Leitura'):' · Desconectado');
        const path='@remote/'+item.id;
        card.dataset.treePath=path;
        open.onclick=()=>this.openRemotePath(item,path);
        const settings=document.createElement('button');settings.type='button';settings.className='saci-volume-action';settings.title=settings.ariaLabel='Configurar conexão';settings.innerHTML='<paje-symbol name="config" size="15"></paje-symbol>';
        settings.onclick=async()=>{if(item.local){await remoteRequest('/local/stop','POST',{});await this.refreshRemotes();globalEventBus.emit('saci:navigate','');return}const result=await openRemoteDialog(item);if(result){delete host.dataset.signature;await this.refreshRemotes()}};
        if(item.local){settings.title=settings.ariaLabel='Parar S3 local';settings.innerHTML='<paje-symbol name="stop" size="15"></paje-symbol>';}
        const node=document.createElement('div');
        node.className='saci-tree-node saci-remote-node';
        const caret=document.createElement('button');
        caret.type='button';
        caret.className='saci-tree-caret';
        caret.setAttribute('aria-expanded','false');
        caret.setAttribute('aria-label','Subpastas de '+item.name);
        caret.textContent='▶';
        card.append(caret,open,settings);
        node.append(card);
        host.append(node);
        this.bindTreeBranch(node,caret,path,0,item);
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
        const section = header.closest('.saci-sidebar-section');
        const collapsed = this.collapsedSections.has(id);

        if (collapsed) {
          this.collapsedSections.delete(id);
        } else {
          this.collapsedSections.add(id);
        }
        section.classList.toggle('is-collapsed', !collapsed);
        header.setAttribute('aria-expanded', String(collapsed));
        saciState.set('collapsedSidebarSections', [...this.collapsedSections]);
      });
    });

    this.listen(this.querySelector('#manage-tags'), 'click', () => globalEventBus.emit('saci:tags-panel'));
    this.listen(this.querySelector('#manage-collections'), 'click', () => globalEventBus.emit('saci:collections-panel'));
    this.bindDropTargets(this.querySelectorAll('.saci-place[data-droppable]'));

    globalEventBus.on('saci:location-changed', ({ path }) => {
      this.currentPath = path;
      this.syncActive();
    });

    globalEventBus.on('saci:reconnect-remote', async ({path,needsPassword}) => {
      await this.refreshRemotes();
      const item=this.remoteConnections.get(path.split('/')[1]);
      if(item){
        item.connected=false;
        item.needsPassword=needsPassword;
        await this.openRemotePath(item,path);
        globalEventBus.emit('saci:refresh');
      }
    });

    globalEventBus.on('saci:fs-changed', () => {
      this.refreshStatus();
    });

    const developer = this.querySelector('#saci-developer');
    const system = this.querySelector('#saci-system');
    const updateSystemTree = () => {
      system.hidden = !developer.checked;
      system.replaceChildren();
      if (developer.checked) {
        system.append(this.renderTreeFolder({ path: '@system', name: '/ (somente leitura)' }, 0));
      }
    };
    developer.checked = localStorage.getItem('saci.developer') === 'true';
    developer.onchange = () => {
      localStorage.setItem('saci.developer', String(developer.checked));
      updateSystemTree();
    };
    updateSystemTree();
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
