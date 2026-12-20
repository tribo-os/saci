/**
 * Saci File Manager — <saci-toolbar>
 * Navegação, trilha de caminho editável, busca, modos de exibição e ações rápidas.
 */

import { PajeElement } from '../../../../paje-ui/js/core/PajeElement.js';
import { globalEventBus } from '../../../../paje-ui/js/core/EventBus.js';
import { remoteLabel } from './SaciRemote.js';
import { SaciDialog } from './SaciDialog.js';
import { SaciContextMenu } from './SaciContextMenu.js';
import { saciState } from '../services/SaciState.js';
import { workspaceFS, normalizePath } from '../services/WorkspaceFS.js';
import { escapeHtml } from '../services/Formatters.js';
import { GUTENBERG_PATH } from '../services/BookCatalog.js';

const VIEW_MODES = [
  { id: 'grid', icon: 'view-grid', label: 'Ícones', shortcut: 'Ctrl+1' },
  { id: 'list', icon: 'view-list', label: 'Lista', shortcut: 'Ctrl+2' },
  { id: 'details', icon: 'view-details', label: 'Detalhes', shortcut: 'Ctrl+3' },
  { id: 'columns', icon: 'view-columns', label: 'Colunas', shortcut: 'Ctrl+4' }
];

const SORT_OPTIONS = [
  { id: 'name', label: 'Nome' },
  { id: 'size', label: 'Tamanho' },
  { id: 'modified', label: 'Modificação' },
  { id: 'type', label: 'Tipo' }
];

export class SaciToolbar extends PajeElement {
  constructor() {
    super();
    this.currentPath = '';
    this.canBack = false;
    this.canForward = false;
    this.editingPath = false;
  }

  render() {
    this.innerHTML = `
      <div class="saci-toolbar">
        <div class="saci-toolbar-group">
          <button type="button" class="saci-icon-btn" id="btn-back" title="Voltar (Alt+←)" disabled>
            <paje-symbol name="back" size="16"></paje-symbol>
          </button>
          <button type="button" class="saci-icon-btn" id="btn-forward" title="Avançar (Alt+→)" disabled>
            <paje-symbol name="forward" size="16"></paje-symbol>
          </button>
          <button type="button" class="saci-icon-btn" id="btn-up" title="Pasta superior (Alt+↑)">
            <paje-symbol name="up" size="16"></paje-symbol>
          </button>
          <button type="button" class="saci-icon-btn" id="btn-refresh" title="Recarregar (F5)">
            <paje-symbol name="refresh" size="16"></paje-symbol>
          </button>
        </div>

        <div class="saci-pathbar" id="saci-pathbar">
          <paje-symbol name="home" size="15" class="saci-pathbar-root"></paje-symbol>
          <div class="saci-crumbs" id="saci-crumbs"></div>
          <button type="button" class="saci-pathbar-edit" id="btn-edit-path" title="Editar caminho (Ctrl+L)">
            <paje-symbol name="edit" size="14"></paje-symbol>
          </button>
        </div>

        <form class="saci-search" role="search">
          <label for="saci-search-input" title="Buscar"><paje-symbol name="search" size="15" aria-hidden="true"></paje-symbol></label>
          <input type="search" id="saci-search-input" placeholder="Buscar nesta pasta"
                 autocomplete="off" spellcheck="false" maxlength="200" aria-label="Buscar nesta pasta" />
          <button type="button" class="saci-search-clear" id="btn-clear-search" hidden aria-label="Limpar busca" title="Limpar busca">✕</button>
        </form>

        <div class="saci-toolbar-group">
          <button type="button" class="saci-pill-btn is-primary" id="btn-new" title="Criar novo item">
            <paje-symbol name="plus" size="15"></paje-symbol>
            <span>Novo</span>
          </button>

          <div class="saci-segmented" id="saci-viewmodes" role="group" aria-label="Modo de exibição">
            ${VIEW_MODES.map(mode => `
              <button type="button" class="saci-segment" data-view="${mode.id}" title="${mode.label} (${mode.shortcut})">
                <paje-symbol name="${mode.icon}" size="15"></paje-symbol>
              </button>
            `).join('')}
          </div>

          <button type="button" class="saci-icon-btn" id="btn-tags" title="Filtrar por tags"><paje-symbol name="filter" size="16"></paje-symbol></button>
          <button type="button" class="saci-icon-btn" id="btn-sort" title="Ordenar itens">
            <paje-symbol name="sort" size="16"></paje-symbol>
          </button>
          <button type="button" class="saci-icon-btn" id="btn-split" title="Dividir a tela (F3)">
            <paje-symbol name="split" size="16"></paje-symbol>
          </button>
          <button type="button" class="saci-icon-btn" id="btn-terminal" title="Terminal integrado (F4)">
            <paje-symbol name="terminal" size="16"></paje-symbol>
          </button>
          <button type="button" class="saci-icon-btn" id="btn-preview" title="Painel de detalhes (F7)">
            <paje-symbol name="panel-right" size="16"></paje-symbol>
          </button>
          <button type="button" class="saci-icon-btn" id="btn-more" title="Mais opções">
            <paje-symbol name="more" size="16"></paje-symbol>
          </button>
        </div>
      </div>
    `;

    this.renderCrumbs();
    this.syncToggles();
  }

  /** Trilha de caminho clicável a partir do caminho corrente. */
  renderCrumbs() {
    const container = this.querySelector('#saci-crumbs');
    if (!container || this.editingPath) return;

    const crumbs = [{ label: workspaceFS.rootLabel, path: '' }];
    if (this.currentPath === GUTENBERG_PATH) {
      crumbs.push({ label: 'Livros', path: 'Books' }, { label: 'Projeto Gutenberg', path: GUTENBERG_PATH });
    } else {
      const segments = normalizePath(this.currentPath).split('/').filter(Boolean);
      segments.forEach((segment, index) => {
        crumbs.push({ label: segment === 'Books' && index === 0 ? 'Livros' : segment === '.Trash' ? 'Lixeira' : segment==='@remote'?'Discos remotos':index===1&&segments[0]==='@remote'?remoteLabel(segment):segment, path: segments.slice(0, index + 1).join('/') });
      });
    }

    container.innerHTML = crumbs.map((crumb, index) => `
      ${index > 0 ? '<span class="saci-crumb-sep">›</span>' : ''}
      <button type="button" class="saci-crumb ${index === crumbs.length - 1 ? 'is-current' : ''}"
              data-path="${escapeHtml(crumb.path)}">${escapeHtml(crumb.label)}</button>
    `).join('');

    container.querySelectorAll('.saci-crumb').forEach(button => {
      this.listen(button, 'click', () => {
        globalEventBus.emit('saci:navigate', button.dataset.path);
      });
      // Soltar itens sobre uma migalha move-os para aquela pasta.
      this.listen(button, 'dragover', (event) => {
        event.preventDefault();
        button.classList.add('is-drop-target');
      });
      this.listen(button, 'dragleave', () => button.classList.remove('is-drop-target'));
      this.listen(button, 'drop', (event) => {
        event.preventDefault();
        button.classList.remove('is-drop-target');
        this.handleDrop(event, button.dataset.path);
      });
    });
  }

  handleDrop(event, destination) {
    try {
      const payload = JSON.parse(event.dataTransfer.getData('application/x-saci-items') || '[]');
      if (payload.length) {
        globalEventBus.emit('saci:move-items', { paths: payload, destination });
      }
    } catch {
      /* payload inválido: nada a fazer */
    }
  }

  /** Troca a trilha por um campo de texto editável. */
  enterPathEdit() {
    const pathbar = this.querySelector('#saci-pathbar');
    const crumbs = this.querySelector('#saci-crumbs');
    if (!pathbar || this.editingPath) return;

    this.editingPath = true;
    pathbar.classList.add('is-editing');
    crumbs.innerHTML = `<input type="text" class="saci-path-input" id="saci-path-input"
                               value="${escapeHtml(workspaceFS.absolute(this.currentPath))}"
                               spellcheck="false" autocomplete="off" />`;

    const input = this.querySelector('#saci-path-input');
    input.focus();
    input.select();

    const commit = () => {
      const raw = input.value.trim();
      const relative = raw.startsWith(workspaceFS.rootPath)
        ? raw.slice(workspaceFS.rootPath.length)
        : raw;
      this.exitPathEdit();
      globalEventBus.emit('saci:navigate', normalizePath(relative));
    };

    this.listen(input, 'keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        commit();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        this.exitPathEdit();
      }
    });
    this.listen(input, 'blur', () => this.exitPathEdit());
  }

  exitPathEdit() {
    if (!this.editingPath) return;
    this.editingPath = false;
    this.querySelector('#saci-pathbar')?.classList.remove('is-editing');
    this.renderCrumbs();
  }

  /** Reflete o estado global nos botões de alternância. */
  syncToggles() {
    const mode = saciState.get('viewMode');
    this.querySelectorAll('.saci-segment').forEach(segment => {
      segment.classList.toggle('is-active', segment.dataset.view === mode);
    });

    this.querySelector('#btn-split')?.classList.toggle('is-active', saciState.get('splitView'));
    this.querySelector('#btn-terminal')?.classList.toggle('is-active', saciState.get('terminalOpen'));
    this.querySelector('#btn-preview')?.classList.toggle('is-active', saciState.get('previewOpen'));

    const back = this.querySelector('#btn-back');
    const forward = this.querySelector('#btn-forward');
    const up = this.querySelector('#btn-up');
    if (back) back.disabled = !this.canBack;
    if (forward) forward.disabled = !this.canForward;
    if (up) up.disabled = normalizePath(this.currentPath) === '';
  }

  openNewMenu(anchor) {
    const rect = anchor.getBoundingClientRect();
    SaciContextMenu.open(rect.left, rect.bottom + 6, [
      { label: 'Nova pasta', icon: 'folder', shortcut: 'Ctrl+Shift+N', action: () => globalEventBus.emit('saci:create-folder') },
      { label: 'Novo arquivo de texto', icon: 'document', action: () => globalEventBus.emit('saci:create-file') },
      { separator: true },
      { label: 'Nova aba', icon: 'plus', shortcut: 'Ctrl+T', action: () => globalEventBus.emit('saci:tab-new') }
    ]);
  }

  openSortMenu(anchor) {
    const rect = anchor.getBoundingClientRect();
    const sortBy = saciState.get('sortBy');
    const ascending = saciState.get('sortOrder') === 'asc';

    SaciContextMenu.open(rect.right - 200, rect.bottom + 6, [
      { title: 'Ordenar por' },
      ...SORT_OPTIONS.map(option => ({
        label: `${option.label}${sortBy === option.id ? (ascending ? '  ↑' : '  ↓') : ''}`,
        icon: sortBy === option.id ? 'check' : '',
        action: () => saciState.applySort(option.id)
      }))
    ]);
  }

  openMoreMenu(anchor) {
    const rect = anchor.getBoundingClientRect();
    SaciContextMenu.open(rect.right - 230, rect.bottom + 6, [
      {
        label: saciState.get('sidebarOpen') ? 'Ocultar barra lateral' : 'Mostrar barra lateral',
        icon: 'panel-left',
        shortcut: 'F9',
        action: () => saciState.toggle('sidebarOpen')
      },
      { separator: true },
      { label: 'Sobre o Saci', icon:'info', action:()=>SaciDialog.about() },
      { label: 'Atalhos de teclado', icon: 'keyboard', shortcut: 'F1', action: () => globalEventBus.emit('saci:toggle-shortcuts') },
      { label: 'Esvaziar a lixeira', icon: 'trash', action: () => globalEventBus.emit('saci:empty-trash') },
      { separator: true },
      { label: 'Restaurar workspace de exemplo', icon: 'restore', danger: true, action: () => globalEventBus.emit('saci:reset-workspace') }
    ]);
  }

  setupEvents() {
    const emit = (id, event) => this.listen(this.querySelector(id), 'click', () => globalEventBus.emit(event));

    emit('#btn-back', 'saci:navigate-back');
    emit('#btn-forward', 'saci:navigate-forward');
    emit('#btn-up', 'saci:navigate-up');
    emit('#btn-refresh', 'saci:refresh');

    this.listen(this.querySelector('#btn-tags'),'click',()=>globalEventBus.emit('saci:tags-panel'));
    this.listen(this.querySelector('#btn-new'), 'click', (event) => this.openNewMenu(event.currentTarget));
    this.listen(this.querySelector('#btn-sort'), 'click', (event) => this.openSortMenu(event.currentTarget));
    this.listen(this.querySelector('#btn-more'), 'click', (event) => this.openMoreMenu(event.currentTarget));

    this.listen(this.querySelector('#btn-split'), 'click', () => saciState.toggle('splitView'));
    this.listen(this.querySelector('#btn-terminal'), 'click', () => saciState.toggle('terminalOpen'));
    this.listen(this.querySelector('#btn-preview'), 'click', () => saciState.toggle('previewOpen'));

    this.querySelectorAll('.saci-segment').forEach(segment => {
      this.listen(segment, 'click', () => saciState.set('viewMode', segment.dataset.view));
    });

    this.listen(this.querySelector('#btn-edit-path'), 'click', () => this.enterPathEdit());
    this.listen(this.querySelector('#saci-pathbar'), 'dblclick', (event) => {
      if (!event.target.closest('.saci-crumb')) this.enterPathEdit();
    });

    const searchInput = this.querySelector('#saci-search-input');
    const clearButton = this.querySelector('#btn-clear-search');
    let debounce, context;
    const submitSearch = () => {
      clearTimeout(debounce);
      if (context) globalEventBus.emit('saci:search', { ...context, query: searchInput.value.trim() });
    };
    const clearSearch = () => {
      searchInput.value = '';
      clearButton.hidden = true;
      submitSearch();
    };

    this.listen(searchInput, 'input', () => {
      clearButton.hidden = !searchInput.value;
      clearTimeout(debounce);
      debounce = setTimeout(submitSearch, context?.provider === 'gutenberg' ? 450 : 160);
    });
    this.listen(searchInput.form, 'submit', event => {
      event.preventDefault();
      submitSearch();
    });
    this.listen(searchInput, 'keydown', event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        clearSearch();
        searchInput.blur();
      }
    });
    this.listen(clearButton, 'click', () => {
      clearSearch();
      searchInput.focus();
    });

    globalEventBus.on('saci:search-context', next => {
      if (context?.paneId === next.paneId && context.path === next.path &&
          context.provider === next.provider && context.query === next.query) return;
      clearTimeout(debounce);
      context = next;
      const label = context.provider === 'gutenberg' ? 'Buscar no Projeto Gutenberg'
        : context.path.startsWith('saci:') || context.path === '.Trash' ? 'Buscar nestes itens'
        : context.path === 'Books' ? 'Buscar nos livros locais' : 'Buscar nesta pasta';
      searchInput.placeholder = label;
      searchInput.setAttribute('aria-label', label);
      this.querySelector('.saci-search').title = context.provider === 'gutenberg'
        ? 'Buscar por título ou autor' : 'Buscar por nome ou use tag: para filtrar por etiqueta';
      searchInput.value = context.query;
      clearButton.hidden = !searchInput.value;
    });

    globalEventBus.on('saci:focus-search', () => {
      searchInput.focus();
      searchInput.select();
    });

    globalEventBus.on('saci:focus-path', () => this.enterPathEdit());

    globalEventBus.on('saci:location-changed', ({ path, canBack, canForward }) => {
      this.currentPath = path;
      this.canBack = canBack;
      this.canForward = canForward;
      this.renderCrumbs();
      this.syncToggles();
    });

    saciState.subscribe(() => this.syncToggles());
  }
}

if (!customElements.get('saci-toolbar')) {
  customElements.define('saci-toolbar', SaciToolbar);
}
