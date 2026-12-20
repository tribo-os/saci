import './components/SaciTags.js';
import {FileClipboard} from './services/FileClipboard.js';
import {showFiles} from './components/FileHistory.js';
/**
 * Saci File Manager — Módulo principal
 *
 * Orquestra abas, histórico de navegação por painel, área de transferência,
 * operações de arquivo e atalhos globais. Os componentes conversam apenas
 * pelo EventBus, de modo que trocar o WorkspaceFS pelo backend real não exige
 * mudanças aqui.
 */

import { globalEventBus } from '../../../paje-ui/js/core/EventBus.js';
import { PajeToast } from '../../../paje-ui/js/components/PajeToast.js';
import '../../../paje-ui/js/components/PajeButton.js';
import '../../../paje-ui/js/components/PajeIcon.js';

import { saciState } from './services/SaciState.js';
window.addEventListener('message',e=>{
  if(e.source===parent&&e.origin==='http://127.0.0.1:8000'&&e.data?.type==='paje:tema'&&['dark','light'].includes(e.data.theme))saciState.set('theme',e.data.theme);
});
if(parent!==window) parent.postMessage({type:'paje:theme-request'},'http://127.0.0.1:8000');
let lastDockRequest;
window.addEventListener('message',e=>{
 if(e.source===parent&&e.data?.type==='saci:refresh'){globalEventBus.emit('saci:refresh');return;}
 if(e.source===parent&&e.data?.type==='saci:trash-items'&&Array.isArray(e.data.paths)&&e.data.paths.length){globalEventBus.emit('saci:trash-items',{paths:e.data.paths});return;}
 if(e.source!==parent||e.origin!=='http://127.0.0.1:8000'||e.data?.type!=='paje:open-library'||!['Downloads','.Trash'].includes(e.data.path))return;
 if(e.data.request&&e.data.request===lastDockRequest)return;lastDockRequest=e.data.request;
 globalEventBus.emit('saci:navigate',e.data.path);
 if(e.data.path==='Downloads'&&typeof e.data.entry==='string'&&e.data.entry.startsWith('Downloads/')&&!e.data.entry.slice(10).includes('/'))workspaceFS.stat(e.data.entry).then(item=>globalEventBus.emit('saci:open-file',item)).catch(()=>{});
});
globalEventBus.on('saci:fs-changed',()=>{
 if(parent!==window) parent.postMessage({type:'paje:trash-changed'},'*');
});
import { workspaceFS, normalizePath, parentOf, basenameOf } from './services/WorkspaceFS.js';
import { GUTENBERG_PATH } from './services/BookCatalog.js';
import { pluralize } from './services/Formatters.js';

import '../../../paje-ui/js/components/PajeSymbol.js';
import './components/SaciTitlebar.js';
import './components/SaciToolbar.js';
import './components/SaciSidebar.js';
import './components/SaciFilePane.js';
import './components/SaciPreviewPanel.js';
import './components/SaciStatusBar.js';
import './components/SaciTerminal.js';
import './components/SaciContextMenu.js';
import { remoteLabel } from './components/SaciRemote.js';
import { SaciDialog } from './components/SaciDialog.js';
import {desktopOrigin} from '../../../paje-ui/js/core/TriboOrigin.js';
import {bindAssociations,fileRequest} from './services/Associations.js';
import './components/SaciShortcuts.js';

/** Rótulos dos locais virtuais exibidos nas abas. */
const VIRTUAL_TITLES = {
  'saci:recent': 'Recentes',
  'saci:starred': 'Favoritos',
  [GUTENBERG_PATH]: 'Projeto Gutenberg',
  '.Trash': 'Lixeira'
};

const VIRTUAL_ICONS = {
  'saci:recent': 'clock',
  'saci:starred': 'star',
  [GUTENBERG_PATH]: 'document',
  '.Trash': 'trash'
};

/** Pilha de navegação de um painel. */
class NavigationHistory {
  constructor(initial = '') {
    this.stack = [initial];
    this.index = 0;
  }

  get current() {
    return this.stack[this.index];
  }

  get canBack() {
    return this.index > 0;
  }

  get canForward() {
    return this.index < this.stack.length - 1;
  }

  push(path) {
    if (path === this.current) return;
    this.stack = this.stack.slice(0, this.index + 1);
    this.stack.push(path);
    this.index = this.stack.length - 1;
  }

  back() {
    if (this.canBack) this.index -= 1;
    return this.current;
  }

  forward() {
    if (this.canForward) this.index += 1;
    return this.current;
  }
}

export class SaciApp {
  constructor() {
    this.root = document.querySelector('.saci-app-window');
    this.activePaneId = 'primary';
    this.histories = {
      primary: new NavigationHistory(''),
      secondary: new NavigationHistory('')
    };

    this.tabs = [this.createTab('')];
    this.activeTabId = this.tabs[0].id;

    this.bindNavigation();
    this.bindTabs();
    this.bindFileOperations();
    this.bindClipboard();
    this.bindLayout();
    this.bindShortcuts();

    this.applyTheme();
    this.applyLayout();
    this.publishTabs();
    this.syncLocation();
  }

  /* ------------------------------ painéis ------------------------------ */

  pane(paneId = this.activePaneId) {
    return document.querySelector(`#pane-${paneId}`);
  }

  get activePane() {
    return this.pane(this.activePaneId);
  }

  get currentPath() {
    return this.histories[this.activePaneId].current;
  }

  /** Título legível de um caminho, usado em abas e mensagens. */
  titleFor(path) {
    if (VIRTUAL_TITLES[path]) return VIRTUAL_TITLES[path];
    if(path==='@remote')return 'Discos remotos';
    if(/^@remote\/[^/]+$/.test(path))return remoteLabel(path.split('/')[1]);
    return normalizePath(path) === '' ? workspaceFS.rootLabel : basenameOf(path);
  }

  iconFor(path) {
    if (VIRTUAL_ICONS[path]) return VIRTUAL_ICONS[path];
    return normalizePath(path) === '' ? 'home' : 'folder';
  }

  async navigate(path, { paneId = this.activePaneId, record = true } = {}) {
    const target = String(path ?? '');
    const history = this.histories[paneId];

    if (record) history.push(target);

    const pane = this.pane(paneId);
    const loading = pane?.setPath(target);
    if (paneId === this.activePaneId) {
      this.syncActiveTab(target);
      this.syncLocation();
    }
    await loading;
  }

  syncLocation() {
    const history = this.histories[this.activePaneId];
    globalEventBus.emit('saci:location-changed', {
      paneId: this.activePaneId,
      path: history.current,
      canBack: history.canBack,
      canForward: history.canForward
    });
    const pane = this.activePane;
    if (pane) {
      globalEventBus.emit('saci:search-context', {
        paneId: this.activePaneId,
        path: pane.currentPath,
        provider: pane.searchProvider,
        query: pane.searchQuery,
        advanced: pane.supportsAdvancedSearch,
        filters: pane.searchFilters
      });
    }
  }

  bindNavigation() {
    globalEventBus.on('saci:navigate', (path) => this.navigate(path));

    globalEventBus.on('saci:pane-navigate', ({ paneId, path }) => {
      this.activePaneId = paneId;
      globalEventBus.emit('saci:pane-focus', paneId);
      this.navigate(path, { paneId });
    });

    globalEventBus.on('saci:navigate-back', () => {
      const history = this.histories[this.activePaneId];
      if (history.canBack) this.navigate(history.back(), { record: false });
    });

    globalEventBus.on('saci:navigate-forward', () => {
      const history = this.histories[this.activePaneId];
      if (history.canForward) this.navigate(history.forward(), { record: false });
    });

    globalEventBus.on('saci:navigate-up', () => {
      const path = this.currentPath;
      if (path === GUTENBERG_PATH) return this.navigate('Books');
      if (String(path).startsWith('saci:')) return this.navigate('');
      if (normalizePath(path) === '') return;
      this.navigate(parentOf(path));
    });

    globalEventBus.on('saci:refresh', () => this.refresh());

    globalEventBus.on('saci:pane-focus', (paneId) => {
      this.activePaneId = paneId;
      this.syncLocation();
    });

    globalEventBus.on('saci:search', ({ paneId, path, provider, query, filters }) => {
      const pane = this.pane(paneId);
      if (paneId !== this.activePaneId || !pane || pane.currentPath !== path || pane.searchProvider !== provider) return;
      pane.setSearch(query, filters || null);
    });

    globalEventBus.on('saci:reindex-home', async () => {
      if (this.reindexing) return;
      this.reindexing = true;
      try {
        await workspaceFS.reindexHome();
        PajeToast.show({type:'info', title:'Reindexando Home', message:'Atualizando o índice dos arquivos do Workspace.'});
        let status = await workspaceFS.indexStatus();
        while (status.active) {
          await new Promise(resolve => setTimeout(resolve, 1200));
          status = await workspaceFS.indexStatus();
        }
        if (status.error) throw Error(status.error);
        PajeToast.show({type:'success', title:'Home reindexada', message:status.count.toLocaleString('pt-BR')+' arquivos e pastas no índice.'});
        await this.refresh();
      } catch (error) {
        PajeToast.show({type:'error',title:'Reindexar Home',message:error.message});
      } finally {
        this.reindexing = false;
      }
    });

    globalEventBus.on('saci:tag-search', (query) => {
      const pane = this.activePane;
      if (!pane) return;
      if (pane.searchProvider === 'gutenberg') this.navigate('Books');
      pane.setSearch(query, null);
      this.syncLocation();
    });

    async function compatibleApps(path) {
      const origin = location.protocol==='https:' ? location.origin : desktopOrigin();
      const url = new URL('/api/loja/apps/compatibilidade',origin);
      if(url.protocol==='http:'&&url.hostname==='localhost')url.hostname='127.0.0.1';
      url.searchParams.set('nome',basenameOf(path));
      const response = await fetch(url,{credentials:'include',cache:'no-store'});
      if(!response.ok)throw Error('Catálogo de compatibilidade indisponível.');
      return response.json();
    }

    async function reportUnavailable(entry, reason, catalog) {
      const {path}=await workspaceFS.openReport({path:entry.path,reason,mime:catalog?.mime||'',
        matches:catalog?.apps?.map(app=>app.nome).slice(0,32)||[],catalog_checked:Boolean(catalog)});
      PajeToast.show({type:'info',title:'Relatório salvo em Documentos',message:basenameOf(path)});
      return path;
    }

    async function showMissingHandler(entry, originalError) {
      const associations = await fileRequest().catch(()=>null);
      if (!associations || entry.path.startsWith('@')) throw originalError;
      const extension = basenameOf(entry.path).split('.').pop()?.toLowerCase();
      const registered = Object.values(associations.types||{}).find(type=>type.extensions.includes(extension));
      if(registered?.handler)throw originalError;
      const catalog=await compatibleApps(entry.path);
      if(!catalog.apps.length){
        await reportUnavailable(entry,'missing-handler',catalog);
        return;
      }
      const confirmed = await SaciDialog.confirm({
        title:'Aplicativos compatíveis na Loja',
        message:catalog.apps.map(app=>app.nome).join(', '),
        confirmText:'Abrir Loja',cancelText:'Fechar',icon:'info'
      });
      if(confirmed){
        const url=new URL('/loja/',desktopOrigin());
        url.searchParams.set('mime',catalog.mime);
        window.open(url.href,'_blank','noopener');
      }
    }

    const openFile = async entry => {
      try {
        document.querySelector('saci-preview-panel :is(audio,video)')?.pause();
        if(!entry.path.startsWith('@')){
          try{await workspaceFS.stat(entry.path)}
          catch(error){
            if(error.status!==404)throw error;
            const catalog=await compatibleApps(entry.path).catch(()=>null);
            await reportUnavailable(entry,'missing-file',catalog);
            return;
          }
        }
        if (/\.epub$/i.test(entry.path) && !/^Books\/.+\/.+\.epub$/i.test(entry.path)) {
          PajeToast.show({type:'info',title:'Organizar para leitura',
            message:'No menu do EPUB, use Organizar para leitura para preparar o livro na biblioteca.'});
          return;
        }
        try{await fileRequest(entry.path)}
        catch(error){await showMissingHandler(entry,error)}
      } catch(error) {
        PajeToast.show({type:'error', title:'Abrir arquivo', message:error.message});
      }
    };
    globalEventBus.on('saci:edit-tags',async entry=>{
      if(!entry.path.startsWith('@'))return globalEventBus.emit('saci:tags-panel',entry);
      const paths=entry.tagPaths||[entry.path], bulk=paths.length>1;
      const initial=bulk?'':(entry.tagStyles?.map(t=>t.name)||entry.tags||[]).join(', ');
      const value=await SaciDialog.prompt({title:bulk?'Adicionar tags a '+paths.length+' itens':'Tags de '+entry.name,label:'Tags separadas por vírgulas',value:initial,confirmText:'Salvar',icon:'filter'});
      if(value===null)return;
      try{await workspaceFS.setTags(entry.path,value.split(',').map(x=>x.trim()).filter(Boolean),paths,bulk?'add':'replace');
        globalEventBus.emit('tribo:tags-changed',{paths});await this.refresh();}
      catch(error){PajeToast.show({type:'error',title:'Tags',message:error.message});}
    });
    globalEventBus.on('saci:open-file', openFile);

    // O carrossel de capas pede a seleção; quem manda no estado é o painel.
    globalEventBus.on('saci:select-path', ({ paneId, path }) => {
      this.pane(paneId)?.selectByPath(path);
    });
    globalEventBus.on('saci:catalog-page', ({ paneId, step }) => {
      this.pane(paneId)?.changeCatalogPage(step, true);
    });
    globalEventBus.on('saci:open-entry', (entry) => {
      if(entry.bundle&&!entry.bundle.tracks)return openFile(entry.bundle.main);
      if (entry.type === 'dir') {
        this.navigate(entry.path);
      } else {
        openFile(entry);
      }
    });

    globalEventBus.on('saci:window-action', (action) => {
      if (action === 'maximize') {
        this.root?.classList.toggle('is-maximized');
        return;
      }
      PajeToast.show({
        type: 'info',
        title: action === 'minimize' ? 'Minimizar' : 'Fechar',
        message: 'O gerenciador de janelas do Tribo OS ainda será conectado.'
      });
    });
  }

  /* -------------------------------- abas -------------------------------- */

  createTab(path) {
    return {
      id: `tab-${Math.random().toString(36).slice(2, 9)}`,
      path,
      title: this.titleFor(path),
      icon: this.iconFor(path)
    };
  }

  publishTabs() {
    globalEventBus.emit('saci:tabs-changed', { tabs: this.tabs, activeId: this.activeTabId });
  }

  syncActiveTab(path) {
    const tab = this.tabs.find(item => item.id === this.activeTabId);
    if (!tab) return;
    tab.path = path;
    tab.title = this.titleFor(path);
    tab.icon = this.iconFor(path);
    this.publishTabs();
  }

  bindTabs() {
    globalEventBus.on('saci:tab-new', (path) => {
      const target = typeof path === 'string' ? path : this.currentPath;
      const tab = this.createTab(target);
      tab.title = this.titleFor(target);
      tab.icon = this.iconFor(target);

      this.tabs.push(tab);
      this.activeTabId = tab.id;
      this.histories.primary = new NavigationHistory(target);
      this.activePaneId = 'primary';

      this.publishTabs();
      this.navigate(target, { record: false });
    });

    globalEventBus.on('saci:tab-select', (id) => {
      const tab = this.tabs.find(item => item.id === id);
      if (!tab || id === this.activeTabId) return;

      this.activeTabId = id;
      this.activePaneId = 'primary';
      this.histories.primary = new NavigationHistory(tab.path);

      this.publishTabs();
      this.navigate(tab.path, { record: false });
    });

    globalEventBus.on('saci:tab-close', (id) => {
      if (this.tabs.length <= 1) return;

      const index = this.tabs.findIndex(item => item.id === id);
      if (index === -1) return;

      this.tabs.splice(index, 1);
      if (this.activeTabId === id) {
        const next = this.tabs[Math.max(0, index - 1)];
        this.activeTabId = next.id;
        this.histories.primary = new NavigationHistory(next.path);
        this.publishTabs();
        this.navigate(next.path, { record: false });
        return;
      }
      this.publishTabs();
    });
  }

  /* -------------------------- operações de arquivo -------------------------- */

  /** Executa uma operação do WorkspaceFS reportando sucesso ou falha. */
  async transfer(paths,destination,mode){
    const sub=x=>Number(/\.(srt|vtt|ass|ssa)$/i.test(x));
    for(const path of [...paths].sort((a,b)=>sub(a)-sub(b)))await workspaceFS[mode](path,destination);
  }

  async run(operation, { success, error = 'Não foi possível concluir a operação.' } = {}) {
    try {
      const result = await operation();
      if (success) PajeToast.show({ type: 'success', title: success.title, message: success.message });
      await this.refresh();
      return result;
    } catch (err) {
      PajeToast.show({ type: 'error', title: 'Erro', message: err.message || error });
      await this.refresh();
      return null;
    }
  }

  async refresh() {
    const primary = this.pane('primary');
    const secondary = this.pane('secondary');

    await primary?.reload();
    if (saciState.get('splitView')) await secondary?.reload();

    globalEventBus.emit('saci:fs-changed');
  }

  /** Caminho onde novos itens são criados (nunca em locais virtuais). */
  targetFolder() {
    const path = this.currentPath;
    if (path === GUTENBERG_PATH) return 'Books';
    return String(path).startsWith('saci:') || path === '.Trash' ? '' : path;
  }

  bindFileOperations() {
    globalEventBus.on('saci:create-folder', async () => {
      const name = await SaciDialog.prompt({
        title: 'Nova pasta',
        label: 'Nome da pasta',
        value: 'Nova pasta',
        confirmText: 'Criar',
        icon: 'folder'
      });
      if (!name) return;

      const parent = this.targetFolder();
      await this.run(() => workspaceFS.mkdir(parent, name), {
        success: { title: 'Pasta criada', message: `"${name}" em ~/${parent || ''}` }
      });
    });

    globalEventBus.on('saci:create-file', async () => {
      const name = await SaciDialog.prompt({
        title: 'Novo arquivo de texto',
        label: 'Nome do arquivo',
        value: 'novo_arquivo.txt',
        confirmText: 'Criar',
        icon: 'document',
        selectBase: true
      });
      if (!name) return;

      const parent = this.targetFolder();
      await this.run(() => workspaceFS.createFile(parent, name, ''), {
        success: { title: 'Arquivo criado', message: `"${name}" em ~/${parent || ''}` }
      });
    });

    globalEventBus.on('saci:rename-item', async ({ path }) => {
      const entry = await workspaceFS.stat(path);
      if (!entry) return;

      const name = await SaciDialog.prompt({
        title: 'Renomear',
        label: `Novo nome para "${entry.name}"`,
        value: entry.name,
        confirmText: 'Renomear',
        icon: 'edit',
        selectBase: entry.type === 'file'
      });
      if (!name || name === entry.name) return;

      await this.run(() => workspaceFS.rename(path, name), {
        success: { title: 'Item renomeado', message: `"${entry.name}" agora é "${name}".` }
      });
    });

    globalEventBus.on('saci:trash-items', async ({ paths }) => {
      if (!paths?.length) return;
      if(paths.some(path=>path.startsWith('@remote/'))){
        const confirmed=await SaciDialog.confirm({title:'Excluir arquivo no servidor?',message:'O arquivo remoto será removido do servidor. Ele não irá para a lixeira local do Saci; a restauração depende do provedor e das políticas de backup.',confirmText:'Excluir no servidor',icon:'trash',danger:true});
        if(!confirmed)return;
        await this.run(()=>Promise.all(paths.map(path=>workspaceFS.trash(path))),{success:{title:'Arquivo remoto excluído',message:'Operação concluída.'}});return;
      }
      await this.run(
        () => Promise.all(paths.map(path => workspaceFS.trash(path))),
        { success: { title: 'Movido para a lixeira', message: `${pluralize(paths.length, 'item', 'itens')} na lixeira.` } }
      );
    });

    globalEventBus.on('saci:delete-items', async ({ paths }) => {
      if (!paths?.length) return;

      const confirmed = await SaciDialog.confirm({
        title: 'Excluir definitivamente',
        message: `${pluralize(paths.length, 'item será excluído', 'itens serão excluídos')} sem possibilidade de restauração.`,
        confirmText: 'Excluir',
        icon: 'trash',
        danger: true
      });
      if (!confirmed) return;

      await this.run(
        () => Promise.all(paths.map(path => workspaceFS.remove(path))),
        { success: { title: 'Itens excluídos', message: `${pluralize(paths.length, 'item removido', 'itens removidos')} definitivamente.` } }
      );
    });

    globalEventBus.on('saci:restore-items', async ({ paths }) => {
      if (!paths?.length) return;
      await this.run(
        () => Promise.all(paths.map(path => workspaceFS.restore(path))),
        { success: { title: 'Itens restaurados', message: 'Os itens voltaram para as pastas de origem.' } }
      );
    });

    globalEventBus.on('saci:empty-trash', async () => {
      const count = await workspaceFS.trashCount();
      if (!count) {
        PajeToast.show({ type: 'info', title: 'Lixeira vazia', message: 'Não há nada para remover.' });
        return;
      }

      const confirmed = await SaciDialog.confirm({
        title: 'Esvaziar a lixeira',
        message: `${pluralize(count, 'item será excluído', 'itens serão excluídos')} definitivamente.`,
        confirmText: 'Esvaziar',
        icon: 'trash',
        danger: true
      });
      if (!confirmed) return;

      await this.run(() => workspaceFS.emptyTrash(), {
        success: { title: 'Lixeira esvaziada', message: `${pluralize(count, 'item removido', 'itens removidos')}.` }
      });
    });

    globalEventBus.on('saci:organize-books', async ({paths,paneId}) => {
      const result = await this.run(async()=>{
        const books=[];
        for(const path of paths)books.push(await workspaceFS.organizeBook(path));
        return books;
      });
      if(!result?.length)return;
      const first=result[0];
      await this.navigate('Books',{paneId});
      this.pane(paneId)?.selectByPath(first.folder);
      const warning=result.find(book=>book.warning)?.warning;
      PajeToast.show({type:warning?'info':'success',title:'Livros organizados',
        message:warning||'Os EPUBs estão disponíveis na biblioteca Livros.'});
    });
    globalEventBus.on('saci:package-files', ({paths,destination})=>this.run(async()=>{
      const sub=x=>Number(/\.(srt|vtt|ass|ssa)$/i.test(x));
      for(const path of [...paths].sort((a,b)=>sub(a)-sub(b)))await workspaceFS.packageImport(path,destination,{},true);
    }));
    globalEventBus.on('saci:move-items', async ({ paths, destination }) => {
      if (!paths?.length) return;
      await this.run(
        () => this.transfer(paths,destination,'move'),
        { success: { title: 'Itens movidos', message: `Destino: ~/${normalizePath(destination) || ''}` } }
      );
    });

    globalEventBus.on('saci:copy-items', async ({ paths, destination }) => {
      if (!paths?.length) return;
      if(destination.startsWith('@remote/')||paths.some(p=>p.startsWith('@remote/'))){
        const ok=await SaciDialog.confirm({title:'Transferir arquivos?',message:'Os objetos serão copiados para o armazenamento selecionado, preservando os arquivos originais.',icon:'share',confirmText:'Copiar'});
        if(!ok)return;
      }
      await this.run(
        () => this.transfer(paths,destination,'copy'),
        { success: { title: 'Itens copiados', message: `Destino: ~/${normalizePath(destination) || ''}` } }
      );
    });

    globalEventBus.on('saci:duplicate-items', async ({ paths }) => {
      if (!paths?.length) return;
      await this.run(
        () => Promise.all(paths.map(path => workspaceFS.copy(path, parentOf(path)))),
        { success: { title: 'Itens duplicados', message: `${pluralize(paths.length, 'cópia criada', 'cópias criadas')}.` } }
      );
    });

    globalEventBus.on('saci:star-items', async ({ paths }) => {
      if (!paths?.length) return;
      await this.run(() => Promise.all(paths.map(path => workspaceFS.toggleStar(path))));
    });

    globalEventBus.on('saci:copy-path', async ({ path }) => {
      const absolute = workspaceFS.absolute(path);
      try {
        await navigator.clipboard.writeText(absolute);
        PajeToast.show({ type: 'success', title: 'Caminho copiado', message: absolute });
      } catch {
        PajeToast.show({ type: 'info', title: 'Caminho', message: absolute });
      }
    });

    // Operações que dependem de processos reais: a interface já está pronta e
    // anuncia o comando que o backend (FastAPI + ferramentas de linha de
    // comando) executará, conforme saci.md.
    globalEventBus.on('saci:run-project', ({ path, command }) => {
      PajeToast.show({
        type: 'info',
        title: 'Execução pendente de backend',
        message: `${command} em ~/${path || ''}`
      });
    });

    globalEventBus.on('saci:stop-project', () => {
      PajeToast.show({ type: 'info', title: 'Nenhum processo em execução', message: 'O supervisor de processos chega com o backend.' });
    });

    globalEventBus.on('saci:compress-items', ({ paths, format }) => {
      const tool = format === 'zip' ? 'zip -r' : 'tar -czf';
      PajeToast.show({
        type: 'info',
        title: `Compactar em .${format}`,
        message: `${tool} — ${pluralize(paths.length, 'item', 'itens')} aguardando o backend.`
      });
    });

    globalEventBus.on('saci:extract-items', ({ path }) => {
      PajeToast.show({
        type: 'info',
        title: 'Extrair arquivo',
        message: `unzip/tar sobre ~/${path} — aguardando o backend.`
      });
    });

    globalEventBus.on('saci:reset-workspace', async () => {
      const confirmed = await SaciDialog.confirm({
        title: 'Restaurar workspace de exemplo',
        message: 'Todas as alterações locais serão descartadas e o conteúdo original voltará.',
        confirmText: 'Restaurar',
        icon: 'restore',
        danger: true
      });
      if (!confirmed) return;

      await workspaceFS.reset();
      this.histories.primary = new NavigationHistory('');
      await this.navigate('', { record: false });
      PajeToast.show({ type: 'success', title: 'Workspace restaurado', message: 'O conteúdo de exemplo foi recriado.' });
    });
  }

  /* --------------------- área de transferência --------------------- */

  bindClipboard() {
    const history = new FileClipboard()
    const changed = () => saciState.set('clipboard', history.latest)
    globalEventBus.on('saci:clipboard', ({ mode, paths, folders }) => {
      if (!paths?.length) return;
      if (history.busy) return
      history.remember(mode, paths, folders || this.activePane.selectedEntries().filter(x=>x.type==='dir').map(x=>x.path))
      changed()
      PajeToast.show({
        type: 'info',
        title: mode === 'cut' ? 'Itens recortados' : 'Itens copiados',
        message: `${pluralize(paths.length, 'item', 'itens')} na área de transferência.`
      });
    });

    const paste = async (entries,destination) => {
      if(history.busy || !entries?.length || this.currentPath==='.Trash')return
      const confirm=()=>SaciDialog.confirm({title:'Transferir arquivos?',message:'Copiar para o destino remoto sem substituir arquivos existentes?',icon:'share',confirmText:'Copiar'})
      const ok=await this.run(()=>history.paste(entries,destination,workspaceFS,confirm,changed))
      if(ok)PajeToast.show({type:'success',title:'Itens colados',message:pluralize(entries.length,'item','itens')+' em ~/'+destination})
      else await this.refresh()
    }
    globalEventBus.on('saci:paste', destination => paste(history.current,typeof destination==='string'?destination:this.targetFolder()))
    globalEventBus.on('saci:paste-history', path => {
      if(history.busy || this.currentPath==='.Trash')return
      const destination=typeof path==='string'?path:this.targetFolder()
      showFiles(history,destination,entries=>paste(entries,destination),changed)
    })
  }

  /* ----------------------------- layout ----------------------------- */

  applyTheme() {
    document.documentElement.setAttribute('data-theme', saciState.get('theme'));
  }

  applyLayout() {
    if (!this.root) return;

    this.root.classList.toggle('is-sidebar-hidden', !saciState.get('sidebarOpen'));
    this.root.classList.toggle('is-preview-hidden', !saciState.get('previewOpen'));
    this.root.classList.toggle('is-split', saciState.get('splitView'));
    this.root.classList.toggle('is-terminal-open', saciState.get('terminalOpen'));
  }

  bindLayout() {
    saciState.subscribe('theme', () => this.applyTheme());
    saciState.subscribe('sidebarOpen', () => this.applyLayout());
    saciState.subscribe('previewOpen', () => this.applyLayout());

    saciState.subscribe('terminalOpen', ({ value }) => {
      this.applyLayout();
      if (value) requestAnimationFrame(() => globalEventBus.emit('saci:terminal-focus'));
    });

    saciState.subscribe('splitView', ({ value }) => {
      this.applyLayout();
      if (value) {
        this.histories.secondary = new NavigationHistory(this.currentPath);
        this.navigate(this.currentPath, { paneId: 'secondary', record: false });
      } else if (this.activePaneId === 'secondary') {
        this.activePaneId = 'primary';
        globalEventBus.emit('saci:pane-focus', 'primary');
      }
    });
  }

  /* ---------------------------- atalhos ---------------------------- */

  bindShortcuts() {
    window.addEventListener('keydown', (event) => {
      if(document.querySelector('.saci-file-history[open]'))return;
      const target = event.composedPath()[0];
      const typing = target instanceof HTMLElement
        && (target.matches('input, textarea, select') || target.isContentEditable);

      // Teclas de função valem mesmo com o foco em um campo de texto.
      switch (event.key) {
        case 'F1': event.preventDefault(); return globalEventBus.emit('saci:toggle-shortcuts');
        case 'F2':
          if (typing) break;
          event.preventDefault();
          return this.renameSelection();
        case 'F3': event.preventDefault(); return saciState.toggle('splitView');
        case 'F4': event.preventDefault(); return saciState.toggle('terminalOpen');
        case 'F5': event.preventDefault(); return this.refresh();
        case 'F7': event.preventDefault(); return saciState.toggle('previewOpen');
        case 'F9': event.preventDefault(); return saciState.toggle('sidebarOpen');
      }

      if (event.altKey && event.key === 'ArrowLeft') {
        event.preventDefault();
        return globalEventBus.emit('saci:navigate-back');
      }
      if (event.altKey && event.key === 'ArrowRight') {
        event.preventDefault();
        return globalEventBus.emit('saci:navigate-forward');
      }
      if (event.altKey && event.key === 'ArrowUp') {
        event.preventDefault();
        return globalEventBus.emit('saci:navigate-up');
      }

      const ctrl = event.ctrlKey || event.metaKey;

      if (ctrl && event.key.toLowerCase() === 'l') {
        event.preventDefault();
        return globalEventBus.emit('saci:focus-path');
      }
      if (ctrl && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        return globalEventBus.emit('saci:focus-search');
      }
      if (ctrl && event.key.toLowerCase() === 't') {
        event.preventDefault();
        return globalEventBus.emit('saci:tab-new');
      }
      if (ctrl && event.key.toLowerCase() === 'w') {
        event.preventDefault();
        return globalEventBus.emit('saci:tab-close', this.activeTabId);
      }
      if (ctrl && event.key === 'Tab') {
        event.preventDefault();
        return this.cycleTab(event.shiftKey ? -1 : 1);
      }

      if (typing) return;

      if (ctrl && ['1', '2', '3', '4'].includes(event.key)) {
        event.preventDefault();
        return saciState.set('viewMode', { 1: 'grid', 2: 'list', 3: 'details', 4: 'columns' }[event.key]);
      }
      if (ctrl && event.shiftKey && event.key.toLowerCase() === 'n') {
        event.preventDefault();
        return globalEventBus.emit('saci:create-folder');
      }
      if (ctrl && event.key.toLowerCase() === 'a') {
        event.preventDefault();
        return this.activePane?.selectAll();
      }
      if (ctrl && ['c', 'x'].includes(event.key.toLowerCase())) {
        const paths = this.selectionPaths();
        if (!paths.length) return;
        event.preventDefault();
        return globalEventBus.emit('saci:clipboard', { mode: event.key.toLowerCase() === 'c' ? 'copy' : 'cut', paths });
      }
      if (ctrl && event.key.toLowerCase() === 'v') {
        event.preventDefault();
        return globalEventBus.emit(event.shiftKey?'saci:paste-history':'saci:paste');
      }
      if (ctrl && event.key.toLowerCase() === 'd') {
        const paths = this.selectionPaths();
        if (!paths.length) return;
        event.preventDefault();
        return globalEventBus.emit('saci:duplicate-items', { paths });
      }
      if (event.key === 'Delete') {
        const paths = this.selectionPaths();
        if (!paths.length) return;
        event.preventDefault();
        return globalEventBus.emit((event.shiftKey || this.activePane?.isTrash) ? 'saci:delete-items' : 'saci:trash-items', { paths });
      }
    });
  }

  selectionPaths() {
    return (this.activePane?.selectedEntries() || []).map(entry => entry.path);
  }

  renameSelection() {
    const selected = this.activePane?.selectedEntries() || [];
    if (selected.length === 1) {
      globalEventBus.emit('saci:rename-item', { path: selected[0].path });
    }
  }

  cycleTab(step) {
    if (this.tabs.length < 2) return;
    const index = this.tabs.findIndex(tab => tab.id === this.activeTabId);
    const next = (index + step + this.tabs.length) % this.tabs.length;
    globalEventBus.emit('saci:tab-select', this.tabs[next].id);
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const app=window.saciApp = new SaciApp();
  bindAssociations(()=>app.refresh());
  const validPath=path=>typeof path==='string' && path.length<=2048 &&
    !path.startsWith('/') && !path.startsWith('@') && !path.includes('\\') &&
    !path.split('/').some(part=>part.startsWith('.') && part!=='.Trash') &&
    !/[\x00-\x1f]/.test(path) && (!path.includes(':')||/^saci:(recent|starred)$/.test(path));
  globalEventBus.shareView?.({
    changed:'saci:location-changed',
    read:()=>validPath(app.currentPath)?{path:app.currentPath}:null,
    apply:async ({path})=>{
      if(validPath(path)&&path!==app.currentPath)await app.navigate(path);
    }
  });
});

// Menus published by the desktop; accept only the parent shell and known actions.
window.addEventListener('message',event=>{
 if(event.source!==parent||event.origin!=='http://127.0.0.1:8000'||event.data?.type!=='paje:menu-action')return;
 const actions={'new-tab':()=>globalEventBus.emit('saci:tab-new'),'new-folder':()=>globalEventBus.emit('saci:create-folder'),'refresh':()=>globalEventBus.emit('saci:refresh'),'home':()=>globalEventBus.emit('saci:navigate',''),'downloads':()=>globalEventBus.emit('saci:navigate','Downloads')};
 if(Object.hasOwn(actions,event.data.action))actions[event.data.action]();
});

// Global launcher shortcut, delegated only to the registered shell.
window.addEventListener('keydown',event=>{
 if(parent!==window&&(event.ctrlKey||event.metaKey)&&event.code==='Space'){
   event.preventDefault();event.stopPropagation();parent.postMessage({type:'paje:search-toggle'},'http://127.0.0.1:8000');
 }
},true);
