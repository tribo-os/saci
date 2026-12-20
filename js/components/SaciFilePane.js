import {remoteLabel} from './SaciRemote.js';
import {libraryRows,previewItem} from '../services/MediaPackages.js';
import {prepareGallery} from '../services/PreviewArt.js';
/**
 * Saci File Manager — <saci-file-pane>
 *
 * Painel de arquivos com quatro modos de exibição (ícones, lista, detalhes e
 * colunas no estilo Finder), seleção múltipla, seleção por laço,
 * arrastar-e-soltar e menu de contexto.
 * Cada instância mantém o próprio caminho, o que viabiliza a tela dividida.
 */

import { PajeElement } from '../../../../paje-ui/js/core/PajeElement.js';
import { globalEventBus } from '../../../../paje-ui/js/core/EventBus.js';
import { SaciContextMenu } from './SaciContextMenu.js';
import { saciState } from '../services/SaciState.js';
import { workspaceFS, normalizePath, parentOf, sortEntries } from '../services/WorkspaceFS.js';
import { GUTENBERG_PATH, gutenbergBooks, gutenbergCover, downloadGutenbergBook } from '../services/BookCatalog.js';
import { fileIconMarkup, iconForEntry, symbolOf, kindOf, accentOf, isImageLike, familyOf } from '../services/FileIcons.js';
import { detectProject } from '../services/ProjectTypes.js';
import { formatBytes, formatDate, pluralize, escapeHtml } from '../services/Formatters.js';

/** Locais virtuais que não correspondem a uma pasta real. */
const VIRTUAL = {
  'saci:recent': { title: 'Recentes', icon: 'recent-folder', empty: 'Nenhum arquivo modificado nas últimas 48 horas.' },
  'saci:starred': { title: 'Favoritos', icon: 'starred-folder', empty: 'Marque itens com ★ para vê-los aqui.' },
  [GUTENBERG_PATH]: { title: 'Projeto Gutenberg', icon: 'document' },
  '.Trash': { title: 'Lixeira', icon: 'trash', empty: 'A lixeira está vazia.' }
};

export class SaciFilePane extends PajeElement {
  constructor() {
    super();
    this.paneId = 'primary';
    this.currentPath = '';
    this.searchQuery = '';
    this.searchFilters = null;
    this.searchIndexState = null;
    this.catalogPage = 1;
    this.catalogPaging = null;
    this.catalogTurn = null;
    this.catalogSource = 'starter';
    this.catalogCategory = '';
    this.catalogMode = 'auto';
    this.catalogBooks = [];
    this.loadSequence = 0;
    /** @type {Array<object>} Entradas atualmente exibidas, na ordem da tela. */
    this.entries = [];
    /** @type {Array<{path: string, entries: Array<object>}>} Colunas dos níveis acima (visão em colunas). */
    this.ancestors = [];
    /** @type {Set<string>} Caminhos selecionados. */
    this.selection = new Set();
    this.anchorIndex = -1;
    this.marquee = null;
    /** Caminho a selecionar assim que a próxima listagem chegar. */
    this.pendingSelection = null;
  }

  connectedCallback() {
    // O id do elemento é "pane-primary"; o identificador usado nos eventos é "primary".
    this.paneId = (this.id || 'pane-primary').replace(/^pane-/, '');
    super.connectedCallback();
    this.setPath(this.getAttribute('path') || '');
  }

  get isVirtual() {
    return Boolean(VIRTUAL[this.currentPath]);
  }

  get isTrash() {
    return this.currentPath === '.Trash';
  }

  get searchProvider() {
    return this.currentPath === GUTENBERG_PATH ? 'gutenberg' : 'workspace';
  }

  render() {
    this.innerHTML = `
      <div class="saci-pane">
        <header class="saci-pane-header" id="pane-header" hidden>
          <paje-symbol name="folder" size="14"></paje-symbol>
          <span class="saci-pane-path" id="pane-header-path">Início</span>
          <button type="button" class="saci-pane-close" id="pane-close" title="Fechar painel">✕</button>
        </header>

        <div class="saci-library-tabs" role="group" aria-label="Origem dos livros" hidden>
          <button type="button" data-book-source="local">Livros locais</button>
          <button type="button" data-book-source="gutenberg">Projeto Gutenberg</button>
        </div>
        <div class="saci-pane-banner" id="pane-banner" hidden></div>

        <section class="saci-book-catalog saci-pane-body" aria-label="Projeto Gutenberg" hidden></section>

        <div class="saci-pane-body" id="pane-body" tabindex="0" role="listbox" aria-label="Conteúdo da pasta"></div>
      </div>
    `;
  }

  /* ------------------------------ dados ------------------------------ */

  async setPath(path) {
    const raw = String(path ?? '');
    this.currentPath = raw.startsWith('saci:') ? raw : normalizePath(raw);
    this.searchQuery = '';
    this.searchFilters = null;
    this.searchIndexState = null;
    this.catalogPage = 1;
    this.catalogSource = 'starter';
    this.catalogCategory = '';
    this.pendingSelection = null;
    this.selection.clear();
    this.anchorIndex = -1;
    await this.reload();
  }

  get supportsIndexedSearch() {
    return !this.isVirtual && !this.currentPath.startsWith('@') && this.searchProvider === 'workspace';
  }

  get supportsAdvancedSearch() {
    return this.supportsIndexedSearch || this.currentPath.startsWith('@remote/');
  }

  get hasSearch() {
    return Boolean(this.searchQuery || this.searchFilters);
  }

  setSearch(query, filters = null) {
    if (query === this.searchQuery && JSON.stringify(filters) === JSON.stringify(this.searchFilters)) return;
    this.searchQuery = query;
    this.searchFilters = this.supportsAdvancedSearch ? filters : null;
    this.searchIndexState = null;
    if (this.searchProvider === 'gutenberg' && query && (this.catalogSource === 'starter' ||
        (this.catalogSource === 'categories' && !this.catalogCategory))) {
      this.catalogSource = 'catalog';
    }
    this.catalogPage = 1;
    this.selection.clear();
    this.anchorIndex = -1;
    return this.reload();
  }

  async reload(pageTurn = null) {
    const body = this.querySelector('#pane-body');
    if (!body) return;
    const sequence = ++this.loadSequence;
    this.catalogTurn = pageTurn;
    this.catalogRequest?.abort();
    this.searchRequest?.abort();
    clearTimeout(this.searchIndexTimer);
    this.searchRequest = new AbortController();
    this.stopBookCovers?.();
    const catalog = this.querySelector('.saci-book-catalog');
    const remote = this.searchProvider === 'gutenberg';
    body.hidden = remote;
    catalog.hidden = !remote;
    this.renderHeader();

    if (remote) {
      this.entries = [];
      this.ancestors = [];
      if (!pageTurn) {
        this.catalogBooks = [];
        this.catalogPaging = null;
        this.emitSelection();
      }
      try {
        await this.loadBookCatalog(catalog, sequence, pageTurn);
      } finally {
        if (sequence === this.loadSequence) this.catalogTurn = null;
      }
      return;
    }

    body.classList.add('is-loading');
    try {
      const [entries, ancestors] = await Promise.all([this.fetchEntries(this.searchRequest.signal), this.fetchAncestors()]);
      if (sequence !== this.loadSequence) return;
      this.entries = entries;
      this.ancestors = ancestors;
    } catch (error) {
      if (sequence !== this.loadSequence) return;
      this.entries = [];
      this.ancestors = [];
      body.textContent = error.message;
      if (this.currentPath.startsWith('@remote/') && ['sftp_session_required','sftp_authentication_required'].includes(error.cause?.code)) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'saci-pill-btn';
        button.textContent = 'Reconectar';
        button.onclick = () => globalEventBus.emit('saci:reconnect-remote', {path:this.currentPath,needsPassword:error.cause?.code==='sftp_authentication_required'});
        body.append(' ',button);
      }
      body.classList.remove('is-loading');
      this.renderHeader();
      this.emitSelection();
      return;
    }
    body.classList.remove('is-loading');

    this.renderEntries();
    this.renderHeader();
    if (this.searchIndexState?.indexing && this.hasSearch) {
      this.searchIndexTimer = setTimeout(() => {
        if (this.isConnected && sequence === this.loadSequence) this.reload();
      }, 1100);
    }

    if (this.pendingSelection) {
      const path = this.pendingSelection;
      this.pendingSelection = null;
      this.selectByPath(path);
    }

    this.emitSelection();
  }

  async changeCatalogPage(step, fromCarousel = false) {
    const paging = this.catalogPaging;
    if (this.searchProvider !== 'gutenberg' || this.catalogTurn || !paging) return;
    if (!(step === 1 && paging.hasNext) && !(step === -1 && paging.page > 1)) return;

    const loading = this.reload({ page: paging.page + step, step, fromCarousel });
    const sequence = this.loadSequence;
    await loading;
    if (!fromCarousel && sequence === this.loadSequence) {
      const next = this.querySelector(`[data-book-page="${step}"]:enabled`)
        || this.querySelector('[data-book-page]:enabled')
        || this.querySelector('.saci-catalog-header h2');
      next?.focus({ preventScroll: true });
    }
  }

  showCatalogCategory(category) {
    this.catalogCategory = category;
    this.searchQuery = '';
    this.searchFilters = null;
    this.searchIndexState = null;
    this.catalogPage = 1;
    this.selection.clear();
    this.focusPane();
    this.reload();
    this.querySelector('.saci-catalog-header h2')?.focus({ preventScroll: true });
  }

  async loadBookCatalog(catalog, sequence, pageTurn) {
    const query = this.searchQuery;
    const catalogSource = this.catalogSource;
    const category = this.catalogCategory;
    const showMode = catalogSource === 'catalog' || Boolean(category);
    const staleNotice = '<p class="saci-catalog-status" role="status">Exibindo a cópia local do catálogo do Gutenberg.</p>';
    this.catalogRequest = new AbortController();
    const { signal } = this.catalogRequest;
    if (!pageTurn) catalog.innerHTML = `
      <div class="saci-catalog-header">
        <h2 tabindex="-1">Projeto Gutenberg</h2>
        <select class="saci-book-mode" aria-label="Pesquisar por" title="Pesquisar por" ${showMode ? '' : 'hidden'}>
          <option value="auto">Busca automática</option>
          <option value="title">Título ou autor</option>
          <option value="topic">Assunto</option>
        </select>
        <div class="saci-segmented" role="group" aria-label="Exibir livros">
          ${[['catalog', 'Catálogo completo'], ['categories', 'Categorias'], ['starter', 'Seleção inicial'], ['downloaded', 'Baixados']].map(([source, label]) =>
            `<button type="button" class="saci-segment${source === catalogSource ? ' is-active' : ''}"
                     aria-pressed="${source === catalogSource}" data-catalog-source="${source}">${label}</button>`).join('')}
        </div>
      </div>
      ${category ? `<div class="saci-catalog-category">
        <button type="button" class="saci-pill-btn" data-category-back>
          <paje-symbol name="back" size="16" aria-hidden="true"></paje-symbol> Todas as categorias
        </button>
        <strong>${escapeHtml(category)}</strong>
      </div>` : ''}
      <p class="saci-catalog-status saci-catalog-page-status" role="status" hidden></p>
      <div class="saci-catalog-results">
        <p class="saci-catalog-status" role="status">${catalogSource === 'catalog' ? 'Consultando o catálogo do Gutenberg…' : 'Carregando livros…'}</p>
      </div>
      <nav class="saci-book-pages" aria-label="Páginas de livros" hidden></nav>
    `;
    const mode = catalog.querySelector('.saci-book-mode');
    mode.value = this.catalogMode;
    const back = catalog.querySelector('[data-category-back]');
    if (back) back.onclick = () => this.showCatalogCategory('');
    mode.onchange = () => {
      this.catalogMode = mode.value;
      this.catalogPage = 1;
      this.reload();
      catalog.querySelector('.saci-book-mode')?.focus();
    };
    const results = catalog.querySelector('.saci-catalog-results');
    const pagination = catalog.querySelector('.saci-book-pages');
    const pageStatus = catalog.querySelector('.saci-catalog-page-status');
    pageStatus.hidden = !pageTurn;
    pageStatus.textContent = pageTurn ? `Carregando página ${pageTurn.page}…` : '';
    results.setAttribute('aria-busy', 'true');
    catalog.querySelectorAll('[data-catalog-source]').forEach(button => {
      button.onclick = () => {
        const next = button.dataset.catalogSource;
        if (next === this.catalogSource && !this.catalogCategory) return;
        this.catalogSource = next;
        this.catalogCategory = '';
        if (next === 'starter' || next === 'categories') this.searchQuery = '';
        this.catalogPage = 1;
        this.selection.clear();
        this.focusPane();
        this.reload();
        catalog.querySelector(`[data-catalog-source="${next}"]`)?.focus();
      };
    });
    try {
      const { books, hasNext, page, lastPage, source, stale, total, byTopic, categories } =
        await gutenbergBooks(query, pageTurn?.page ?? this.catalogPage, catalogSource, this.catalogMode, category, signal);
      if (sequence !== this.loadSequence) return;
      if (source === 'categories') {
        results.innerHTML = `
          ${stale ? staleNotice : ''}
          <div class="saci-catalog-categories">
            ${categories.map(({ name, total }, index) => `
              <button type="button" class="saci-catalog-category-card" data-category-index="${index}">
                <paje-symbol name="document" size="22" aria-hidden="true"></paje-symbol>
                <span><strong>${escapeHtml(name)}</strong><small>${pluralize(total, 'livro', 'livros')}</small></span>
              </button>`).join('')}
          </div>`;
        results.querySelectorAll('[data-category-index]').forEach(button => {
          button.onclick = () => this.showCatalogCategory(categories[Number(button.dataset.categoryIndex)].name);
        });
        return;
      }
      if (pageTurn && (page !== pageTurn.page || source !== this.catalogPaging?.source)) {
        throw new Error(`Não foi possível carregar a página ${pageTurn.page}. Tente novamente.`);
      }
      this.catalogPage = page;
      this.catalogPaging = { page, lastPage, hasNext, source };
      this.catalogBooks = books.map(book => ({
        type: 'file',
        name: 'livro.epub',
        displayName: book.title,
        path: book.path || `${GUTENBERG_PATH}/${book.id}`,
        book: { author: book.author, source: 'Projeto Gutenberg', subject: book.subject },
        catalogBook: book
      }));
      const status = {
        starter: 'Seleção inicial',
        catalog: query ? (byTopic ? 'Resultados por assunto' : 'Resultados por título ou autor') : category ? 'Livros da categoria' : 'Catálogo completo',
        downloaded: 'Baixados'
      }[source];
      const term = query && source !== 'starter' ? ` para “${escapeHtml(query)}”` : '';
      const languages = { pt: 'Português', en: 'Inglês', fr: 'Francês', es: 'Espanhol', de: 'Alemão', it: 'Italiano' };
      results.innerHTML = `
        <p class="saci-catalog-status" role="status">${status}${term} · ${pluralize(total, 'livro', 'livros')}</p>
        ${stale ? staleNotice : ''}
        ${!books.length ? `<p class="saci-catalog-status" role="status">${source === 'downloaded' && !query
          ? 'Seus EPUBs baixados aparecem aqui.' : 'Nenhum livro encontrado.'}</p>` : ''}
        <div class="saci-book-cards">
          ${books.map((book, index) => {
            const details = [book.subject, languages[book.language] || book.language].filter(Boolean).join(' · ');
            return `
              <article class="saci-book-card">
                <button type="button" class="saci-book-cover" data-cover-index="${index}"
                        aria-label="Ver detalhes de ${escapeHtml(book.title)}" aria-pressed="false">
                  <paje-symbol name="document" size="32" aria-hidden="true"></paje-symbol>
                </button>
                <strong>${escapeHtml(book.title)}</strong>
                ${book.author ? `<span>${escapeHtml(book.author)}</span>` : ''}
                ${details ? `<span>${escapeHtml(details)}</span>` : ''}
                <button type="button" class="saci-pill-btn" data-book-index="${index}">${book.path ? 'Abrir livro' : 'Baixar EPUB'}</button>
                <p class="saci-catalog-error" role="alert" hidden></p>
              </article>`;
          }).join('')}
        </div>
      `;
      pagination.hidden = page === 1 && !hasNext;
      pagination.innerHTML = `
        <button type="button" class="saci-pill-btn" data-book-page="-1" ${page === 1 ? 'disabled' : ''}>
          <paje-symbol name="back" size="16" aria-hidden="true"></paje-symbol> Anterior
        </button>
        <span aria-live="polite">Página ${page}${lastPage ? ' de ' + lastPage : ''}</span>
        <button type="button" class="saci-pill-btn" data-book-page="1" ${hasNext ? '' : 'disabled'}>
          Próxima <paje-symbol name="forward" size="16" aria-hidden="true"></paje-symbol>
        </button>
      `;
      this.stopBookCovers = this.observeBookCovers(results, books, signal);
      results.querySelectorAll('[data-cover-index]').forEach(button => {
        button.onclick = () => {
          this.focusPane();
          this.selectByPath(this.catalogBooks[Number(button.dataset.coverIndex)].path);
        };
      });
      const selected = pageTurn?.fromCarousel ? this.catalogBooks.at(pageTurn.step === 1 ? 0 : -1) : null;
      if (pageTurn) {
        this.selection.clear();
        results.scrollTop = 0;
      }
      if (selected) this.selectByPath(selected.path);
      else this.emitSelection();
      pageStatus.hidden = true;
      results.querySelectorAll('[data-book-index]').forEach(button => {
        button.onclick = () => this.bookAction(books[Number(button.dataset.bookIndex)], button);
      });
      pagination.querySelectorAll('[data-book-page]').forEach(button => {
        button.onclick = () => this.changeCatalogPage(Number(button.dataset.bookPage));
      });
    } catch (error) {
      if (sequence !== this.loadSequence) return;
      if (pageTurn) {
        pageStatus.textContent = error.message;
      } else {
        const status = results.firstElementChild;
        status.setAttribute('role', 'alert');
        status.textContent = error.message;
        if (catalogSource === 'catalog' || catalogSource === 'categories') {
          const retry = document.createElement('button');
          retry.type = 'button';
          retry.className = 'saci-pill-btn';
          retry.textContent = 'Tentar novamente';
          retry.onclick = () => this.reload();
          results.append(retry);
        }
      }
    } finally {
      if (sequence === this.loadSequence) results.removeAttribute('aria-busy');
    }
  }

  observeBookCovers(results, books, signal) {
    const queue = [];
    let loading = false;
    async function loadVisible() {
      if (loading) return;
      loading = true;
      try {
        while (!signal.aborted && queue.length) {
          const target = queue.shift();
          try {
            const book = books[Number(target.dataset.coverIndex)];
            const src = await gutenbergCover(book, signal);
            if (!src || signal.aborted || !target.isConnected) continue;
            const cover = new Image();
            cover.alt = '';
            cover.src = src;
            await cover.decode();
            if (!signal.aborted) target.replaceChildren(cover);
          } catch { /* Keep the placeholder when cover art is unavailable. */ }
        }
      } finally {
        loading = false;
      }
    }
    const observer = new IntersectionObserver(records => {
      for (const record of records) {
        if (!record.isIntersecting) continue;
        observer.unobserve(record.target);
        queue.push(record.target);
      }
      loadVisible();
    }, { root: results, rootMargin: '80px' });
    results.querySelectorAll('[data-cover-index]').forEach(cover => observer.observe(cover));
    return () => observer.disconnect();
  }

  async bookAction(book, button) {
    this.focusPane();
    if (book.path) {
      globalEventBus.emit('saci:open-file', { path: book.path, name: book.title });
      return;
    }

    const errorMessage = button.parentElement.querySelector('.saci-catalog-error');
    errorMessage.hidden = true;
    button.disabled = true;
    button.textContent = 'Baixando…';
    try {
      const { path } = await downloadGutenbergBook(book);
      const catalogEntry = this.catalogBooks.find(entry => entry.catalogBook === book);
      const selected = catalogEntry && this.selection.delete(catalogEntry.path);
      book.path = path;
      if (catalogEntry) {
        catalogEntry.path = path;
        if (selected) this.selection.add(path);
        this.emitSelection();
      }
      button.textContent = 'Abrir livro';
      if (button.isConnected) {
        const target = button.parentElement.querySelector('.saci-book-cover');
        const src = await gutenbergCover(book, this.catalogRequest.signal).catch(() => '');
        if (src && target.isConnected) {
          const cover = new Image();
          cover.alt = '';
          cover.src = src;
          target.replaceChildren(cover);
        }
      }
    } catch (error) {
      button.textContent = 'Baixar EPUB';
      errorMessage.textContent = error.message;
      errorMessage.hidden = false;
    } finally {
      button.disabled = false;
    }
  }

  /**
   * A visão em colunas precisa de uma hierarquia real; buscas e locais
   * virtuais reúnem itens soltos, então recaem na lista.
   */
  get supportsColumns() {
    return !this.isVirtual && !this.hasSearch;
  }

  get inColumnMode() {
    return saciState.get('viewMode') === 'columns' && this.supportsColumns;
  }

  /** Conteúdo de cada nível acima do atual, uma coluna por ancestral. */
  async fetchAncestors() {
    if (!this.inColumnMode) return [];

    const segments = normalizePath(this.currentPath).split('/').filter(Boolean);
    const paths = [''];
    segments.forEach((_, index) => paths.push(segments.slice(0, index + 1).join('/')));

    // O último caminho é o atual, já carregado em this.entries.
    return Promise.all(paths.slice(0, -1).map(async (path) => ({
      path,
      entries: await workspaceFS.list(path, saciState.listOptions())
    })));
  }

  async fetchEntries(signal) {
    if (this.currentPath === 'saci:recent' || this.currentPath === 'saci:starred') {
      const rows = await (this.currentPath === 'saci:recent' ? workspaceFS.recent(40) : workspaceFS.starred());
      const query = this.searchQuery.toLocaleLowerCase();
      return query.length < 2 ? rows : rows.filter(row => row.name.toLocaleLowerCase().includes(query));
    }

    const path = this.currentPath;
    const options = saciState.listOptions({
      showHidden: this.isTrash ? true : saciState.get('showHidden')
    });
    const query = this.searchQuery;
    const books = !options.showHidden && ['Books', 'Books/Gutenberg'].includes(path);
    if (this.supportsAdvancedSearch && this.hasSearch && (!books || this.searchFilters || /^tag:/i.test(query))) {
      const result = await workspaceFS.searchIndex(query, path, options, this.searchFilters, signal);
      if (!signal.aborted) this.searchIndexState = result;
      return result.items;
    }
    if (query && !books) return workspaceFS.search(query, path, options);

    const rows = await workspaceFS.list(path, options);
    const entries = await libraryRows(workspaceFS, path, rows, options.showHidden);
    if (!books) return entries;

    const matches = query ? entries.filter(entry =>
      [entry.displayName || entry.name, entry.bundle?.book?.author].some(text =>
        text?.toLocaleLowerCase().includes(query.toLocaleLowerCase()))) : entries;
    return sortEntries(matches, options.sortBy, options.sortOrder);
  }

  renderHeader() {
    const header = this.querySelector('#pane-header');
    const label = this.querySelector('#pane-header-path');
    if (header && label) {
      header.hidden = !saciState.get('splitView');
      label.textContent = this.isVirtual
        ? VIRTUAL[this.currentPath].title
        : workspaceFS.absolute(this.currentPath);
    }

    const libraryTabs = this.querySelector('.saci-library-tabs');
    const remote = this.searchProvider === 'gutenberg';
    libraryTabs.hidden = !remote && this.currentPath.split('/')[0] !== 'Books';
    libraryTabs.querySelectorAll('[data-book-source]').forEach(button => {
      button.setAttribute('aria-pressed', String((button.dataset.bookSource === 'gutenberg') === remote));
    });

    const banner = this.querySelector('#pane-banner');
    if (!banner) return;

    if (!remote && this.hasSearch) {
      banner.hidden = false;
      banner.innerHTML = `
        <paje-symbol name="search" size="14"></paje-symbol>
        <span>${this.searchIndexState?.limited ? 'Primeiros ' : ''}${pluralize(this.entries.length, 'resultado', 'resultados')}
          ${this.searchQuery ? ` para <strong>${escapeHtml(this.searchQuery)}</strong>` : ' com os filtros atuais'}
          ${this.searchIndexState?.indexing ? ' · Atualizando índice…' : ''}
          ${this.searchIndexState?.partial ? ' · Busca parcial: selecione uma subpasta para restringir.' : ''}</span>
      `;
    } else if (this.isTrash && this.entries.length) {
      banner.hidden = false;
      banner.innerHTML = `
        <paje-symbol name="info" size="14"></paje-symbol>
        <span>Itens na lixeira podem ser restaurados para a pasta de origem.</span>
      `;
    } else {
      banner.hidden = true;
      banner.innerHTML = '';
    }
  }

  /* --------------------------- renderização --------------------------- */

  renderEntries() {
    this.stopGallery?.();
    const body = this.querySelector('#pane-body');
    if (!body) return;

    // A visão em colunas se desenha mesmo com a última coluna vazia: as
    // colunas anteriores continuam sendo a navegação.
    if (this.inColumnMode) {
      body.innerHTML = this.columnsMarkup();
      this.syncSelectionClasses();
      this.revealLastColumn();
      return;
    }

    if (!this.entries.length) {
      body.innerHTML = this.emptyStateMarkup();
      return;
    }

    const mode = saciState.get('viewMode');
    const library=this.currentPath.split('/')[0];
    const label={Music:'Músicas',Pictures:'Imagens',Models3D:'Modelos 3D',Videos:'Vídeos',Books:'Livros'}[library];
    if (mode === 'details') {
      body.innerHTML = this.detailsMarkup();
    } else if (mode === 'list' || mode === 'columns') {
      // 'columns' só chega aqui quando não há hierarquia (busca, lixeira,
      // favoritos): um resultado plano se lê melhor como lista.
      body.innerHTML = `<div class="saci-list">${this.entries.map((entry, index) => this.rowMarkup(entry, index, false)).join('')}</div>`;
    } else {
      const heading=typeof label==='string'?`<div class="saci-gallery-title"><strong>${label}</strong><span>${this.entries.length} itens</span></div>`:'';
      body.innerHTML = heading+`<div class="saci-grid ${heading?'saci-showcase '+library:''}" style="--tile: ${saciState.get('tileSize')}px">${this.entries.map((entry, index) => this.tileMarkup(entry, index)).join('')}</div>`;
    }

    this.syncSelectionClasses();
    if(typeof label==='string'&&!this.isTrash)this.stopGallery=prepareGallery(body,this.entries);
  }

  /* ------------------------- visão em colunas ------------------------- */

  /**
   * Uma coluna por nível, da raiz até a pasta atual — o modo de colunas do
   * Finder. A última coluna é a listagem corrente, então ela reaproveita toda
   * a mecânica de seleção, arrasto e menu de contexto dos outros modos.
   */
  columnsMarkup() {
    const chain = [...this.ancestors, { path: this.currentPath, entries: this.entries }];

    return `
      <div class="saci-columns" id="saci-columns">
        ${chain.map((column, depth) => this.columnMarkup(
          column,
          depth === chain.length - 1,
          chain[depth + 1]?.path
        )).join('')}
      </div>
    `;
  }

  /**
   * @param {{path: string, entries: Array<object>}} column
   * @param {boolean} isLast Coluna corrente, que aceita seleção e arrasto.
   * @param {string} [openPath] Filho revelado na coluna seguinte.
   */
  columnMarkup(column, isLast, openPath) {
    if (!column.entries.length) {
      return `
        <div class="saci-column ${isLast ? 'is-last' : ''}" data-path="${escapeHtml(column.path)}">
          <div class="saci-column-empty">
            <paje-symbol name="folder" size="22"></paje-symbol>
            <span>Pasta vazia</span>
          </div>
        </div>
      `;
    }

    return `
      <div class="saci-column ${isLast ? 'is-last' : ''}" data-path="${escapeHtml(column.path)}">
        ${column.entries.map((entry, index) => `
          <div class="saci-col-item ${isLast ? 'saci-item' : ''} ${entry.path === openPath ? 'is-open' : ''}"
               data-path="${escapeHtml(entry.path)}" data-type="${entry.type}"
               ${isLast ? `data-index="${index}" draggable="true" role="option"` : `data-nav="${escapeHtml(entry.path)}"`}
               style="--accent: ${accentOf(entry)}" title="${escapeHtml(entry.displayName || entry.name)}">
            <span class="saci-col-icon">${this.rowIconMarkup(entry)}</span>
            <span class="saci-col-name">${escapeHtml(entry.displayName || entry.name)}</span>
            ${entry.starred ? '<span class="saci-emblem is-star">★</span>' : ''}
            ${this.projectDotMarkup(entry)}
            ${entry.type === 'dir' ? '<paje-symbol name="chevron-right" size="12" class="saci-col-caret"></paje-symbol>' : ''}
          </div>
        `).join('')}
      </div>
    `;
  }

  /** Nas colunas só cabe um ponto na cor do projeto. */
  projectDotMarkup(entry) {
    const project = detectProject(entry);
    if (!project) return '';
    return `<span class="saci-project-dot" style="--accent: ${project.accent}" title="${escapeHtml(project.label)}"></span>`;
  }

  /** Mantém a coluna mais profunda visível ao entrar em uma pasta. */
  revealLastColumn() {
    const columns = this.querySelector('#saci-columns');
    if (columns) columns.scrollLeft = columns.scrollWidth;
  }

  /**
   * Clique numa coluna anterior: pasta vira a coluna corrente; arquivo faz o
   * painel recuar até o nível dele e fica selecionado.
   */
  enterFromColumn(path, type) {
    if (type === 'dir') {
      globalEventBus.emit('saci:pane-navigate', { paneId: this.paneId, path });
      return;
    }

    this.pendingSelection = path;
    globalEventBus.emit('saci:pane-navigate', { paneId: this.paneId, path: parentOf(path) });
  }

  emptyStateMarkup() {
    const virtual = VIRTUAL[this.currentPath];
    const message = this.searchIndexState?.indexing ? 'Indexando arquivos…'
      : this.searchIndexState?.partial ? 'Nenhum resultado nas pastas consultadas.'
      : this.hasSearch ? (this.searchQuery ? `Nenhum item corresponde a "${escapeHtml(this.searchQuery)}".` : 'Nenhum item corresponde aos filtros.')
      : (virtual ? virtual.empty : 'Esta pasta está vazia.');

    return `
      <div class="saci-empty">
        <paje-icon name="${this.hasSearch ? 'search' : (virtual?.icon || 'files')}" size="56"></paje-icon>
        <p>${message}</p>
        ${!virtual && !this.hasSearch ? '<span class="saci-empty-hint">Use o botão <strong>Novo</strong> ou solte arquivos aqui.</span>' : ''}
      </div>
    `;
  }

  /** Miniatura real quando há imagem; caso contrário, o ícone Pajé. */
  thumbMarkup(entry, size) {
    if (entry.src) {
      return `<img class="saci-thumb-img" src="${escapeHtml(entry.src)}" alt="" loading="lazy" decoding="async" />`;
    }
    return `${fileIconMarkup(entry, size)}`;
  }

  /** Nas linhas, miniatura real quando existe; símbolo vetorial caso contrário. */
  rowIconMarkup(entry) {
    if (entry.src) {
      return `<img class="saci-thumb-img" src="${escapeHtml(entry.src)}" alt="" loading="lazy" decoding="async" />`;
    }
    return `${fileIconMarkup(entry, 18)}`;
  }

  /** Selo do tipo de projeto detectado na pasta (saci.md). */
  projectChipMarkup(entry) {
    const project = detectProject(entry);
    if (!project) return '';

    return `<span class="saci-project-chip" style="--accent: ${project.accent}">`
      + `<span class="saci-project-dot"></span>${escapeHtml(project.label)}`
      + `${project.git ? '<span class="saci-project-git" title="Repositório git">git</span>' : ''}</span>`;
  }

  emblemsMarkup(entry) {
    const emblems = [];
    if(entry.tags?.length)emblems.push('<span class="saci-emblem is-tag" title="'+escapeHtml(entry.tags.join(', '))+'">#</span>');
    if (entry.starred) emblems.push('<span class="saci-emblem is-star" title="Favorito">★</span>');
    if (entry.hidden) emblems.push('<span class="saci-emblem is-hidden" title="Oculto">◍</span>');
    return emblems.length ? `<span class="saci-emblems">${emblems.join('')}</span>` : '';
  }

  /** Buscas e locais virtuais reúnem itens de pastas diferentes. */
  searchOrigin(entry) {
    const parent = entry.parent || '';
    if (!parent.startsWith('@remote/')) return parent ? '~/' + parent : '~';
    const [,id,...folders] = parent.split('/');
    return [remoteLabel(id),...folders].join(' / ');
  }

  showsOrigin() {
    return this.hasSearch || this.currentPath.startsWith('saci:');
  }

  /** Nesses casos, saber de onde o item veio vale mais que o tamanho. */
  metaFor(entry) {
    if (this.showsOrigin()) return this.searchOrigin(entry);
    return entry.type === 'dir' ? (entry.childCount == null ? 'Pasta' : pluralize(entry.childCount, 'item', 'itens')) : formatBytes(entry.size);
  }

  tileMarkup(entry, index) {
    // Numa pasta de projeto, o tipo diz mais que a contagem de itens.
    const project = this.projectChipMarkup(entry);
    const meta = escapeHtml(entry.description || "") || project || this.metaFor(entry);

    return `
      <div class="saci-item saci-tile" role="option" draggable="true"
           data-path="${escapeHtml(entry.path)}" data-type="${entry.type}" data-index="${index}"
           style="--accent: ${accentOf(entry)}" title="${escapeHtml(entry.displayName || entry.name)}">
        <div class="saci-tile-thumb saci-family-${familyOf(entry)}">
          ${this.thumbMarkup(entry, Math.round(saciState.get('tileSize') * 0.6))}
          ${this.emblemsMarkup(entry)}
        </div>
        <div class="saci-tile-name">${escapeHtml(entry.displayName || entry.name)}</div>
        <div class="saci-tile-meta">${meta}</div>
      </div>
    `;
  }

  rowMarkup(entry, index, detailed) {
    const size = entry.type === 'dir' ? (entry.childCount == null ? 'Pasta' : pluralize(entry.childCount, 'item', 'itens')) : formatBytes(entry.size);
    const origin = this.showsOrigin() ? `<span class="saci-row-origin">${escapeHtml(this.searchOrigin(entry))}</span>` : '';

    return `
      <div class="saci-item saci-row ${detailed ? 'is-detailed' : ''}" role="option" draggable="true"
           data-path="${escapeHtml(entry.path)}" data-type="${entry.type}" data-index="${index}"
           style="--accent: ${accentOf(entry)}">
        <span class="saci-row-name">
          <span class="saci-row-icon">${this.rowIconMarkup(entry)}</span>
          <span class="saci-row-label">${escapeHtml(entry.displayName || entry.name)}</span>
          ${entry.starred ? '<span class="saci-emblem is-star">★</span>' : ''}
          ${this.projectChipMarkup(entry)}
          ${origin}
        </span>
        ${detailed ? `<span class="saci-row-kind"><span class="saci-chip">${escapeHtml(kindOf(entry))}</span></span>` : ''}
        <span class="saci-row-size">${size}</span>
        <span class="saci-row-date">${formatDate(entry.mtime)}</span>
        ${detailed ? `<span class="saci-row-perm">${escapeHtml(entry.permissions)}</span>` : ''}
      </div>
    `;
  }

  detailsMarkup() {
    const sortBy = saciState.get('sortBy');
    const arrow = saciState.get('sortOrder') === 'asc' ? '↑' : '↓';
    const head = (id, label) => `
      <button type="button" class="saci-col-head ${sortBy === id ? 'is-sorted' : ''}" data-sort="${id}">
        ${label}${sortBy === id ? ` <span class="saci-col-arrow">${arrow}</span>` : ''}
      </button>
    `;

    return `
      <div class="saci-details">
        <div class="saci-details-head">
          ${head('name', 'Nome')}
          ${head('type', 'Tipo')}
          ${head('size', 'Tamanho')}
          ${head('modified', 'Modificado')}
          <span class="saci-col-head is-static">Permissões</span>
        </div>
        <div class="saci-details-body">
          ${this.entries.map((entry, index) => this.rowMarkup(entry, index, true)).join('')}
        </div>
      </div>
    `;
  }

  /* ----------------------------- seleção ----------------------------- */

  syncSelectionClasses() {
    this.querySelectorAll('.saci-item').forEach(item => {
      item.classList.toggle('is-selected', this.selection.has(item.dataset.path));
    });
  }

  selectedEntries() {
    return this.entries.filter(entry => this.selection.has(entry.path));
  }

  emitSelection() {
    if (this.searchProvider === 'gutenberg') {
      globalEventBus.emit('saci:selection-changed', {
        paneId: this.paneId,
        path: this.currentPath,
        total: this.catalogBooks.length,
        entries: this.catalogBooks.filter(entry => this.selection.has(entry.path)),
        gallery: this.catalogBooks,
        catalogPaging: this.catalogPaging
      });
      return;
    }
    globalEventBus.emit('saci:selection-changed', {
      paneId: this.paneId,
      path: this.currentPath,
      total: this.entries.length,
      entries: this.selectedEntries(),
      // Todas as imagens da listagem alimentam o carrossel de capas.
      gallery: this.entries.map(previewItem).filter(entry => entry.type === 'file' && (entry.model || entry.book || isImageLike(entry) || ['mime-audio','mime-ebook'].includes(iconForEntry(entry)) || (entry.src && /\.pdf$/i.test(entry.name))))
    });
  }

  /** Seleciona um item pelo caminho, trazendo-o para a área visível. */
  selectByPath(path) {
    if (this.searchProvider === 'gutenberg') {
      const index = this.catalogBooks.findIndex(entry => entry.path === path);
      if (index === -1) return;
      this.selection = new Set([path]);
      this.querySelectorAll('[data-cover-index]').forEach(button => {
        button.setAttribute('aria-pressed', String(Number(button.dataset.coverIndex) === index));
      });
      this.querySelector(`[data-cover-index="${index}"]`)?.scrollIntoView({ block: 'nearest' });
      this.emitSelection();
      return;
    }
    const index = this.entries.findIndex(entry => entry.path === path || entry.bundle?.main.path === path);
    if (index === -1) return;

    this.applySelection(index);
    this.querySelector(`.saci-item[data-index="${index}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  applySelection(index, { additive = false, range = false } = {}) {
    const entry = this.entries[index];
    if (!entry) return;

    if (range && this.anchorIndex >= 0) {
      const [start, end] = [this.anchorIndex, index].sort((a, b) => a - b);
      if (!additive) this.selection.clear();
      for (let i = start; i <= end; i += 1) this.selection.add(this.entries[i].path);
    } else if (additive) {
      if (this.selection.has(entry.path)) {
        this.selection.delete(entry.path);
      } else {
        this.selection.add(entry.path);
      }
      this.anchorIndex = index;
    } else {
      this.selection.clear();
      this.selection.add(entry.path);
      this.anchorIndex = index;
    }

    this.syncSelectionClasses();
    this.emitSelection();
  }

  selectAll() {
    this.entries.forEach(entry => this.selection.add(entry.path));
    this.syncSelectionClasses();
    this.emitSelection();
  }

  clearSelection() {
    this.selection.clear();
    this.anchorIndex = -1;
    this.syncSelectionClasses();
    this.emitSelection();
  }

  focusPane() {
    globalEventBus.emit('saci:pane-focus', this.paneId);
  }

  /* ------------------------------ ações ------------------------------ */

  open(entry) {
    if (!entry) return;
    if (this.isTrash) {
      const bounds = this.getBoundingClientRect();
      SaciContextMenu.open(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2, this.contextItemsFor(entry));
      return;
    }
    if (entry.bundle && !entry.bundle.tracks) return globalEventBus.emit('saci:open-file',entry.bundle.main);
    if (entry.type === 'dir') {
      globalEventBus.emit('saci:pane-navigate', { paneId: this.paneId, path: entry.path });
    } else {
      globalEventBus.emit('saci:open-file', entry);
    }
  }

  contextItemsFor(entry) {
    const selected = this.selectedEntries();
    const many = selected.length > 1;
    const paths = selected.map(item => item.path);
    const folders = selected.filter(x=>x.type==='dir').map(x=>x.path);

    if (this.isTrash) {
      return [
        { label: 'Restaurar', icon: 'restore', action: () => globalEventBus.emit('saci:restore-items', { paths }) },
        { separator: true },
        { label: many ? `Excluir ${selected.length} itens` : 'Excluir definitivamente', icon: 'trash', danger: true, action: () => globalEventBus.emit('saci:delete-items', { paths }) }
      ];
    }

    const canOrganizeBooks = selected.length && selected.every(item =>
      item.type==='file' && !item.path.startsWith('@') && /\.epub$/i.test(item.path));
    return [
      ...(canOrganizeBooks ? [{label:'Organizar para leitura',icon:'package',
        action:()=>globalEventBus.emit('saci:organize-books',{paths,paneId:this.paneId})}] : []),
      ...(!canOrganizeBooks&&['Music','Books','Videos','Pictures','Models3D'].includes(this.currentPath)&&selected.every(x=>x.type==='file')&&paths.length?
        [{label:'Organizar em pacote',icon:'package',action:()=>globalEventBus.emit('saci:package-files',{paths,destination:this.currentPath})}]:[]),
      { label: 'Abrir', icon: 'chevron-right', shortcut: 'Enter', action: () => this.open(entry) },
      ...(entry.type === 'dir' ? [{ label: 'Abrir em nova aba', icon: 'plus', action: () => globalEventBus.emit('saci:tab-new', entry.path) }] : []),
      { separator: true },
      { label: 'Copiar', icon: 'copy', shortcut: 'Ctrl+C', action: () => globalEventBus.emit('saci:clipboard', { mode: 'copy', paths, folders }) },
      { label: 'Recortar', icon: 'cut', shortcut: 'Ctrl+X', action: () => globalEventBus.emit('saci:clipboard', { mode: 'cut', paths, folders }) },
      ...(!many && entry.type==='dir'?this.pasteItems(entry.path):[]),
      { label: 'Duplicar', icon: 'copy', action: () => globalEventBus.emit('saci:duplicate-items', { paths }) },
      { separator: true },
      ...(!many && /^(Documents|Downloads|Pictures|Music|Videos|Projects|Models3D|Books|Desktop)(\/|$)/.test(entry.path)
        ? [{label:'Verificar com ClamAV',icon:'search',action:()=>parent.postMessage({type:'tribo:scan',path:entry.path},
           location.protocol==='https:'?'https://'+location.hostname+':8445':'http://127.0.0.1:8000')}] : []),
      ...this.archiveItems(entry, selected),
      { label: 'Renomear', icon: 'edit', shortcut: 'F2', disabled: many, action: () => globalEventBus.emit('saci:rename-item', { path: entry.path }) },
      { label: entry.starred ? 'Remover dos favoritos' : 'Adicionar aos favoritos', icon: 'star', action: () => globalEventBus.emit('saci:star-items', { paths }) },
      ...(!entry.path.startsWith('@')||entry.type==='file'&&!many?[{label:many?'Adicionar tags à seleção':'Editar tags',icon:'filter',action:()=>globalEventBus.emit('saci:edit-tags',{...entry,tagPaths:many?paths:[entry.path]})}]:[]),
      { label: 'Copiar caminho', icon: 'share', action: () => globalEventBus.emit('saci:copy-path', { path: entry.path }) },
      { separator: true },
      { label: many ? `Mover ${selected.length} itens para a lixeira` : 'Mover para a lixeira', icon: 'trash', shortcut: 'Delete', danger: true, action: () => globalEventBus.emit('saci:trash-items', { paths }) }
    ];
  }

  /**
   * O menu muda com o tipo: compactados oferecem extração, o resto oferece
   * compactação (saci.md).
   */
  archiveItems(entry, selected) {
    const paths = selected.map(item => item.path);

    if (selected.length === 1 && familyOf(entry) === 'archive') {
      return [
        { separator: true },
        { label: 'Extrair aqui', icon: 'package', action: () => globalEventBus.emit('saci:extract-items', { path: entry.path, into: this.currentPath }) },
        { label: 'Extrair para uma pasta', icon: 'folder', action: () => globalEventBus.emit('saci:extract-items', { path: entry.path, into: null }) }
      ];
    }

    return [
      { separator: true },
      { label: 'Compactar em .zip', icon: 'archive', action: () => globalEventBus.emit('saci:compress-items', { paths, format: 'zip' }) },
      { label: 'Compactar em .tar.gz', icon: 'archive', action: () => globalEventBus.emit('saci:compress-items', { paths, format: 'tar.gz' }) }
    ];
  }

  pasteItems(destination) {
    return [
      {label:'Colar',icon:'paste',shortcut:'Ctrl+V',disabled:!saciState.get('clipboard'),action:()=>globalEventBus.emit('saci:paste',destination)},
      {label:'Histórico de colagem…',icon:'copy',shortcut:'Ctrl+Shift+V',action:()=>globalEventBus.emit('saci:paste-history',destination)}
    ]
  }

  contextItemsForBackground() {

    if (this.isTrash) {
      return [
        { label: 'Esvaziar a lixeira', icon: 'trash', danger: true, disabled: !this.entries.length, action: () => globalEventBus.emit('saci:empty-trash') }
      ];
    }

    return [
      { label: 'Nova pasta', icon: 'folder', shortcut: 'Ctrl+Shift+N', action: () => globalEventBus.emit('saci:create-folder') },
      { label: 'Novo arquivo de texto', icon: 'document', action: () => globalEventBus.emit('saci:create-file') },
      { separator: true },
      ...this.pasteItems(),
      { label: 'Selecionar tudo', icon: 'filter', shortcut: 'Ctrl+A', action: () => this.selectAll() },
      { separator: true },
      { label: 'Recarregar', icon: 'refresh', shortcut: 'F5', action: () => globalEventBus.emit('saci:refresh') },
      { label: 'Abrir terminal aqui', icon: 'terminal', shortcut: 'F4', action: () => saciState.set('terminalOpen', true) }
    ];
  }

  /* ------------------------ eventos delegados ------------------------ */

  setupEvents() {
    const body = this.querySelector('#pane-body');

    this.listen(this.querySelector('#pane-close'), 'click', () => saciState.set('splitView', false));
    this.querySelectorAll('[data-book-source]').forEach(button => {
      this.listen(button, 'click', () => {
        const remote = button.dataset.bookSource === 'gutenberg';
        if (remote === (this.searchProvider === 'gutenberg')) {
          this.focusPane();
          return;
        }
        globalEventBus.emit('saci:pane-navigate', { paneId: this.paneId, path: remote ? GUTENBERG_PATH : 'Books' });
      });
    });
    this.listen(this.querySelector('.saci-book-catalog'), 'focusin', () => {
      if (!this.classList.contains('is-active')) this.focusPane();
    });

    this.listen(body, 'pointerdown', () => {
      this.marquee = null;
      this.focusPane();
    });
    this.listen(body, 'wheel', event => {
      const column = event.target.closest('.saci-column');
      if (!column || event.ctrlKey || event.shiftKey || event.deltaX || !event.deltaY) return;
      if (column.scrollHeight > column.clientHeight) return;
      const strip = column.parentElement;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? strip.clientWidth : 1;
      const before = strip.scrollLeft;
      strip.scrollLeft += event.deltaY * unit;
      if (strip.scrollLeft !== before) event.preventDefault();
    }, { passive: false });

    this.listen(body, 'click', (event) => {
      // O navegador envia um clique ao soltar o laço de seleção.
      if (this.marquee && event.detail > 0) {
        this.marquee = null;
        return;
      }
      const sortHead = event.target.closest('[data-sort]');
      if (sortHead) {
        saciState.applySort(sortHead.dataset.sort);
        return;
      }

      // Item de uma coluna anterior: recua para aquele nível.
      const ancestor = event.target.closest('[data-nav]');
      if (ancestor) return this.enterFromColumn(ancestor.dataset.nav, ancestor.dataset.type);

      const item = event.target.closest('.saci-item');
      if (!item) {
        if (!event.target.closest('.saci-col-head')) this.clearSelection();
        return;
      }

      const additive = event.ctrlKey || event.metaKey;
      const range = event.shiftKey;

      // Nas colunas, um clique simples numa pasta já revela o nível seguinte;
      // com modificador, o clique volta a ser apenas seleção.
      if (this.inColumnMode && item.dataset.type === 'dir' && !this.entries[Number(item.dataset.index)]?.bundle?.book && !additive && !range) {
        this.applySelection(Number(item.dataset.index));
        globalEventBus.emit('saci:pane-navigate', { paneId: this.paneId, path: item.dataset.path });
        return;
      }

      this.applySelection(Number(item.dataset.index), { additive, range });
    });

    this.listen(body, 'dblclick', (event) => {
      const item = event.target.closest('.saci-item');
      if (!item) return;
      this.open(this.entries[Number(item.dataset.index)]);
    });

    this.listen(body, 'contextmenu', (event) => {
      event.preventDefault();
      this.focusPane();

      const item = event.target.closest('.saci-item');
      if (item) {
        const index = Number(item.dataset.index);
        if (!this.selection.has(item.dataset.path)) this.applySelection(index);
        SaciContextMenu.open(event.clientX, event.clientY, this.contextItemsFor(this.entries[index]));
      } else {
        SaciContextMenu.open(event.clientX, event.clientY, this.contextItemsForBackground());
      }
    });

    this.bindDragAndDrop(body);
    this.bindMarquee(body);
    this.bindKeyboard(body);

    globalEventBus.on('saci:pane-focus', (paneId) => {
      this.classList.toggle('is-active', paneId === this.paneId);
    });

    // Mudanças de preferências que exigem novo desenho ou nova consulta.
    // Entrar no modo de colunas exige carregar os níveis acima.
    saciState.subscribe('viewMode', () => this.reload());
    saciState.subscribe('tileSize', () => {
      if (saciState.get('viewMode') === 'grid') this.renderEntries();
    });
    saciState.subscribe('sortBy', () => this.reload());
    saciState.subscribe('sortOrder', () => this.reload());
    saciState.subscribe('showHidden', () => this.reload());
    saciState.subscribe('splitView', () => this.renderHeader());
  }

  bindDragAndDrop(body) {
    // Pastas de qualquer coluna aceitam itens soltos, não só a coluna corrente.
    const DROPPABLE = '.saci-item[data-type="dir"], .saci-col-item[data-type="dir"]';

    this.listen(body, 'dragstart', (event) => {
      const item = event.target.closest('.saci-item');
      if (!item) return;

      if (!this.selection.has(item.dataset.path)) {
        this.applySelection(Number(item.dataset.index));
      }

      const paths = [...this.selection];
      event.dataTransfer.effectAllowed = 'copyMove';
      event.dataTransfer.setData('application/x-saci-items', JSON.stringify(paths));
      event.dataTransfer.setData('text/plain', paths.map(path => workspaceFS.absolute(path)).join('\n'));
      body.classList.add('is-dragging');
      if (parent !== window) parent.postMessage({ type: 'paje:drag-start', paths }, '*');
    });

    this.listen(body, 'dragend', () => {
      body.classList.remove('is-dragging');
      this.querySelectorAll('.is-drop-target').forEach(el => el.classList.remove('is-drop-target'));
      if (parent !== window) parent.postMessage({ type: 'paje:drag-end' }, '*');
    });

    this.listen(body, 'dragover', (event) => {
      const folder = event.target.closest(DROPPABLE);
      event.preventDefault();
      event.dataTransfer.dropEffect = event.ctrlKey ? 'copy' : 'move';

      this.querySelectorAll('.is-drop-target').forEach(el => {
        if (el !== folder) el.classList.remove('is-drop-target');
      });
      if (folder) folder.classList.add('is-drop-target');
      body.classList.toggle('is-drop-zone', !folder);
    });

    this.listen(body, 'dragleave', (event) => {
      if (event.target === body) body.classList.remove('is-drop-zone');
    });

    this.listen(body, 'drop', (event) => {
      event.preventDefault();
      body.classList.remove('is-drop-zone');

      const folder = event.target.closest(DROPPABLE);
      folder?.classList.remove('is-drop-target');

      let paths = [];
      try {
        paths = JSON.parse(event.dataTransfer.getData('application/x-saci-items') || '[]');
      } catch {
        return;
      }
      if (!paths.length) return;

      const destination = folder ? folder.dataset.path : this.currentPath;
      if (this.isVirtual && !folder) return;

      globalEventBus.emit(event.ctrlKey ? 'saci:copy-items' : 'saci:move-items', { paths, destination });
    });
  }

  /** Seleção por laço iniciada em área vazia do painel. */
  bindMarquee(body) {
    this.listen(body, 'mousedown', (event) => {
      // A visão em colunas navega em vez de varrer área — sem laço nela.
      if (this.inColumnMode) return;
      if (event.button !== 0 || event.target.closest('.saci-item') || event.target.closest('.saci-col-head')) return;

      const bodyRect = body.getBoundingClientRect();
      const origin = {
        x: event.clientX - bodyRect.left + body.scrollLeft,
        y: event.clientY - bodyRect.top + body.scrollTop
      };

      const box = document.createElement('div');
      box.className = 'saci-marquee';
      body.appendChild(box);

      const baseline = (event.ctrlKey || event.metaKey) ? new Set(this.selection) : new Set();

      const onMove = (moveEvent) => {
        const current = {
          x: moveEvent.clientX - bodyRect.left + body.scrollLeft,
          y: moveEvent.clientY - bodyRect.top + body.scrollTop
        };
        const rect = {
          left: Math.min(origin.x, current.x),
          top: Math.min(origin.y, current.y),
          width: Math.abs(current.x - origin.x),
          height: Math.abs(current.y - origin.y)
        };

        if (!this.marquee && Math.max(rect.width, rect.height) < 3) return;
        this.marquee = rect;
        Object.assign(box.style, {
          left: `${rect.left}px`,
          top: `${rect.top}px`,
          width: `${rect.width}px`,
          height: `${rect.height}px`
        });

        this.selection = new Set(baseline);
        const left = bodyRect.left + rect.left - body.scrollLeft;
        const top = bodyRect.top + rect.top - body.scrollTop;
        body.querySelectorAll('.saci-item').forEach(item => {
          const bounds = item.getBoundingClientRect();
          const intersects = bounds.left < left + rect.width && bounds.right > left
            && bounds.top < top + rect.height && bounds.bottom > top;

          if (intersects) this.selection.add(item.dataset.path);
        });
        this.syncSelectionClasses();
      };

      const onUp = () => {
        box.remove();
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        this.emitSelection();
      };

      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });
  }

  bindKeyboard(body) {
    this.listen(body, 'keydown', (event) => {
      const mode = saciState.get('viewMode');
      const columns = mode === 'grid' ? this.columnCount() : 1;
      let handled = true;

      switch (event.key) {
        case 'ArrowRight':
          if (this.inColumnMode) this.enterSelectedFolder();
          else this.moveFocus(1, event);
          break;
        case 'ArrowLeft':
          if (this.inColumnMode) globalEventBus.emit('saci:navigate-up');
          else this.moveFocus(-1, event);
          break;
        case 'ArrowDown': this.moveFocus(columns, event); break;
        case 'ArrowUp': this.moveFocus(-columns, event); break;
        case 'Home': this.applySelection(0, { range: event.shiftKey }); break;
        case 'End': this.applySelection(this.entries.length - 1, { range: event.shiftKey }); break;
        case 'Enter': this.open(this.selectedEntries()[0]); break;
        case 'Backspace':
          globalEventBus.emit('saci:navigate-up');
          break;
        case 'Escape': this.clearSelection(); break;
        default: handled = false;
      }

      if (handled) event.preventDefault();
    });
  }

  /** Seta para a direita nas colunas: entra na pasta selecionada. */
  enterSelectedFolder() {
    const entry = this.selectedEntries()[0];
    if (entry?.type === 'dir') {
      globalEventBus.emit('saci:pane-navigate', { paneId: this.paneId, path: entry.path });
    }
  }

  moveFocus(step, event) {
    if (!this.entries.length) return;
    const current = this.anchorIndex >= 0 ? this.anchorIndex : 0;
    const next = Math.max(0, Math.min(this.entries.length - 1, current + step));

    this.applySelection(next, { range: event.shiftKey });
    this.anchorIndex = event.shiftKey ? this.anchorIndex : next;
    this.querySelector(`.saci-item[data-index="${next}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  /** Quantidade de colunas visíveis na grade, medida pela posição vertical dos itens. */
  columnCount() {
    const items = [...this.querySelectorAll('.saci-item')];
    if (!items.length) return 1;
    const firstTop = items[0].offsetTop;
    const count = items.filter(item => item.offsetTop === firstTop).length;
    return Math.max(1, count);
  }

  /** Caminho da pasta acima da atual — usado pelo SaciApp. */
  parentPath() {
    return parentOf(this.currentPath);
  }
}

if (!customElements.get('saci-file-pane')) {
  customElements.define('saci-file-pane', SaciFilePane);
}
