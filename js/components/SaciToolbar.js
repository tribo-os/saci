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

        <div class="saci-search-anchor">
        <form class="saci-search" role="search" id="saci-search-form">
          <label for="saci-search-input" title="Buscar"><paje-symbol name="search" size="15" aria-hidden="true"></paje-symbol></label>
          <input type="search" id="saci-search-input" placeholder="Buscar nesta pasta"
                 autocomplete="off" spellcheck="false" maxlength="200" aria-label="Buscar nesta pasta" />
          <button type="button" class="saci-search-clear" id="btn-clear-search" hidden aria-label="Limpar busca" title="Limpar busca">✕</button>
          <button type="button" class="saci-search-advanced-toggle" id="btn-search-advanced" hidden
                  aria-expanded="false" aria-controls="saci-search-advanced" title="Busca avançada" aria-label="Busca avançada">
            <paje-symbol name="filter" size="15" aria-hidden="true"></paje-symbol>
          </button>
        </form>
        <div id="saci-search-advanced" class="saci-search-advanced" hidden>
          <div class="saci-search-fields">
            <label>Nome<select form="saci-search-form" name="match">
              <option value="contains">Contém</option><option value="starts">Começa com</option>
              <option value="ends">Termina com</option><option value="exact">É igual a</option>
              <option value="regex">Expressão regular</option>
            </select></label>
            <label>Tipo<select form="saci-search-form" name="kind">
              <option value="all">Arquivos e pastas</option><option value="file">Apenas arquivos</option>
              <option value="dir">Apenas pastas</option>
            </select></label>
            <label>Extensões<input form="saci-search-form" name="extensions" maxlength="200" placeholder=".txt, .pdf"></label>
            <label>Data<select form="saci-search-form" name="date_kind">
              <option value="mtime">Modificação</option><option value="birth">Criação</option>
            </select></label>
            <label>De<input type="date" form="saci-search-form" name="date_from"></label>
            <label>Até<input type="date" form="saci-search-form" name="date_to"></label>
            <label>Permissões<input form="saci-search-form" name="permissions" maxlength="4"
                                     pattern="[0-7]{3,4}" inputmode="numeric" placeholder="Ex.: 640" list="saci-permission-options"></label>
            <datalist id="saci-permission-options">
              <option value="400" label="Dono pode ler"></option>
              <option value="200" label="Dono pode escrever"></option>
              <option value="100" label="Dono pode executar"></option>
              <option value="040" label="Grupo pode ler"></option>
              <option value="020" label="Grupo pode escrever"></option>
              <option value="010" label="Grupo pode executar"></option>
              <option value="004" label="Outros podem ler"></option>
              <option value="002" label="Outros podem escrever"></option>
              <option value="001" label="Outros podem executar"></option>
            </datalist>
            <label>Comparar permissões<select form="saci-search-form" name="permission_match">
              <option value="contains">Incluir bits</option><option value="exact">Modo exato</option>
            </select></label>
            <label>Coleção<select form="saci-search-form" name="collection"><option value="">Qualquer coleção</option></select></label>
            <label>Adicionar etiqueta<select id="saci-search-tag-picker"><option value="">Escolher etiqueta</option></select></label>
            <label class="saci-search-wide">Etiquetas<input form="saci-search-form" name="tags" maxlength="500"
                       placeholder="Pesquisa, |Pessoal, -Arquivado" aria-describedby="saci-search-tags-help">
            </label>
          </div>
          <small id="saci-search-tags-help">Separe com vírgulas. Use | para qualquer uma e - para excluir.</small>
          <small id="saci-search-regex-help" hidden>Use uma expressão POSIX no campo de busca. Exemplo <code>^relatorio.*[.]txt$</code></small>
          <div class="saci-search-actions">
            <label><input type="checkbox" name="recursive" form="saci-search-form" checked> Incluir subpastas</label>
            <button type="button" class="saci-pill-btn" id="btn-search-reset">Limpar filtros</button>
            <button type="submit" class="saci-pill-btn is-primary" form="saci-search-form">Buscar</button>
          </div>
        </div>
        </div>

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
      { label: 'Reindexar Home', icon: 'refresh', action: () => globalEventBus.emit('saci:reindex-home') },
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
    const form = searchInput.form;
    const clearButton = this.querySelector('#btn-clear-search');
    const advancedButton = this.querySelector('#btn-search-advanced');
    const advanced = this.querySelector('#saci-search-advanced');
    const collection = form.elements.collection;
    const tagPicker = this.querySelector('#saci-search-tag-picker');
    const regexHelp = this.querySelector('#saci-search-regex-help');
    let debounce, context;
    const showRegexHelp = () => {
      const regex = form.elements.match.value === 'regex';
      regexHelp.hidden = !regex;
      searchInput.placeholder = regex ? 'Digite a expressão regular' : (searchInput.getAttribute('aria-label') || 'Buscar nesta pasta');
      if (regex) searchInput.setAttribute('aria-describedby', regexHelp.id);
      else searchInput.removeAttribute('aria-describedby');
    };
    const toggleAdvanced = open => {
      advanced.hidden = !open;
      for (const field of advanced.querySelectorAll('input,select')) field.disabled = !open;
      advancedButton.setAttribute('aria-expanded', String(open));
      if (!open) return;
      advanced.style.translate = '';
      const bounds = advanced.getBoundingClientRect();
      const shift = Math.max(0, 8 - bounds.left) - Math.max(0, bounds.right - innerWidth + 8);
      if (shift) advanced.style.translate = shift + 'px';
      workspaceFS.collections().then(groups => {
        const selected = collection.value || context?.filters?.collection || '';
        collection.replaceChildren(new Option('Qualquer coleção',''), ...groups.map(group => new Option(group.name, group.name)));
        collection.value = selected;
      }).catch(() => {});
      workspaceFS.catalogTags().then(tags => {
        tagPicker.replaceChildren(new Option('Escolher etiqueta',''), ...tags.map(tag => new Option(tag.name, tag.name)));
      }).catch(() => {});
    };
    this.listen(tagPicker, 'change', () => {
      if (!tagPicker.value) return;
      const tags = form.elements.tags;
      const existing = tags.value.split(',').map(tag => tag.trim()).filter(Boolean);
      if (!existing.includes(tagPicker.value)) tags.value = [...existing, tagPicker.value].join(', ');
      tagPicker.value = '';
    });
    const resetFields = () => {
      const query = searchInput.value;
      form.reset();
      searchInput.value = query;
      showRegexHelp();
    };
    const applySearch = (filters = context?.filters || null) => {
      clearTimeout(debounce);
      if (context) {
        const payload = { ...context, query: searchInput.value.trim(), filters };
        context = payload;
        advancedButton.classList.toggle('is-active', Boolean(filters));
        clearButton.hidden = !payload.query && !filters;
        globalEventBus.emit('saci:search', payload);
      }
    };
    const clearSearch = () => {
      searchInput.value = '';
      clearButton.hidden = true;
      resetFields();
      applySearch(null);
    };

    this.listen(searchInput, 'input', () => {
      clearButton.hidden = !searchInput.value;
      clearTimeout(debounce);
      if (advanced.hidden) debounce = setTimeout(() => applySearch(), context?.path.startsWith('@remote/') ? 500 : context?.provider === 'gutenberg' ? 450 : 160);
    });
    this.listen(form, 'submit', event => {
      event.preventDefault();
      if (advanced.hidden) return applySearch();
      const filters = Object.fromEntries(new FormData(form));
      filters.recursive = form.elements.recursive.checked;
      for (const key of ['date_from', 'date_to']) {
        if (!filters[key]) delete filters[key];
      }
      applySearch(filters);
      toggleAdvanced(false);
      searchInput.focus();
    });
    this.listen(searchInput, 'keydown', event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (!advanced.hidden) toggleAdvanced(false);
        else { clearSearch(); searchInput.blur(); }
      }
    });
    this.listen(advanced, 'keydown', event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      toggleAdvanced(false);
      advancedButton.focus();
    });
    this.listen(advancedButton, 'click', () => {
      clearTimeout(debounce);
      toggleAdvanced(advanced.hidden);
    });
    this.listen(document,'pointerdown', event => {
      if (!advanced.hidden && !event.target.closest('.saci-search-anchor')) toggleAdvanced(false);
    });
    this.listen(form.elements.match, 'change', showRegexHelp);
    this.listen(this.querySelector('#btn-search-reset'), 'click', () => {
      resetFields();
      applySearch(null);
      toggleAdvanced(false);
      searchInput.focus();
    });
    this.listen(clearButton, 'click', () => {
      clearSearch();
      toggleAdvanced(false);
      searchInput.focus();
    });

    globalEventBus.on('saci:search-context', next => {
      const sameScope = context?.paneId === next.paneId && context.path === next.path && context.provider === next.provider;
      if (sameScope && context.query === next.query && context.filters === next.filters) return;
      clearTimeout(debounce);
      context = next;
      if (!sameScope) toggleAdvanced(false);
      advancedButton.hidden = !next.advanced;
      advancedButton.classList.toggle('is-active', Boolean(next.filters));
      resetFields();
      for (const [key,value] of Object.entries(next.filters || {})) {
        if (key === 'recursive') form.elements.recursive.checked = value;
        else if (key === 'collection' && value && !Array.from(collection.options).some(option => option.value === value)) {
          collection.add(new Option(value,value,true,true));
        } else if (form.elements[key]) form.elements[key].value = value;
      }
      showRegexHelp();
      const remote = context.path.startsWith('@remote/');
      const birth = form.elements.date_kind.querySelector('option[value=birth]');
      birth.disabled = birth.hidden = remote;
      const label = remote ? 'Buscar nesta pasta remota e subpastas'
        : context.provider === 'gutenberg' ? 'Buscar no Projeto Gutenberg'
        : context.path.startsWith('saci:') || context.path === '.Trash' ? 'Buscar nestes itens'
        : context.path === 'Books' ? 'Buscar nos livros locais' : 'Buscar nesta pasta';
      searchInput.setAttribute('aria-label', label);
      showRegexHelp();
      searchInput.value = context.query;
      clearButton.hidden = !searchInput.value && !context.filters;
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
