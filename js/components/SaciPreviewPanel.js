import {previewItem} from '../services/MediaPackages.js';
import {artwork} from '../services/PreviewArt.js';
import { GUTENBERG_PATH, gutenbergCover } from '../services/BookCatalog.js';

import {documentPreview} from '../services/DocumentPreview.js';
/**
 * Saci File Manager — <saci-preview-panel>
 * Painel de detalhes: capa, metadados e ações do item selecionado.
 *
 * Para imagens, a capa vira um carrossel (<saci-cover-flow>) com todas as
 * imagens visíveis no painel de arquivos. O cabeçalho é redesenhado em separado
 * do corpo para que a troca de capa anime em vez de piscar.
 */

import { PajeElement } from '../../../../paje-ui/js/core/PajeElement.js';
import { globalEventBus } from '../../../../paje-ui/js/core/EventBus.js';
import './SaciCoverFlow.js';
import { workspaceFS } from '../services/WorkspaceFS.js';
import { saciState } from '../services/SaciState.js';
import { fileIconMarkup, iconForEntry, kindOf, accentOf, familyOf, isTextLike, isImageLike } from '../services/FileIcons.js';
import { formatBytes, formatDateFull, pluralize, escapeHtml } from '../services/Formatters.js';
import { detectProject } from '../services/ProjectTypes.js';

export class SaciPreviewPanel extends PajeElement {
  constructor() {
    super();
    /** @type {Array<object>} Itens selecionados. */
    this.entries = [];
    /** @type {Array<object>} Imagens disponíveis no painel, para o carrossel. */
    this.gallery = [];
    this.paneId = 'primary';
    this.path = '';
    this.catalogPaging = null;
    /** @type {import('./SaciCoverFlow.js').SaciCoverFlow|null} */
    this.cover = null;
  }

  render() {
    this.innerHTML = '<div class="saci-preview" id="saci-preview"></div>';
    this.renderContent();
  }

  /* ----------------------------- composição ----------------------------- */

  get activeEntry() {
    if (this.entries.length === 1) return previewItem(this.entries[0]);
    if (!this.entries.length && (this.path.split('/')[0] === 'Books' || this.path === GUTENBERG_PATH)) {
      return this.gallery.find(entry => entry.book);
    }
    return null;
  }

  renderContent() {
    const host = this.querySelector('#saci-preview');
    if (!host) return;
    this.disposeEditor?.();this.disposeEditor=null;
    this.modelRequest?.abort();
    this.artRequest?.abort();
    const old=host.querySelector('audio,video');
    if(old){old.pause();old.removeAttribute('src');old.load()}
    if (!saciState.get('previewOpen')) {
      this.cover = null;
      host.replaceChildren();
      return;
    }

    if (this.entries.length > 1) {
      this.cover = null;
      host.innerHTML = this.multiMarkup();
      return;
    }

    const entry = this.activeEntry;
    if (!entry) {
      this.cover = null;
      host.innerHTML = this.emptyMarkup();
      return;
    }
    const slides = this.slidesFor(entry);

    // Preserve o foco nas setas ao substituir as capas por outra página.
    if (!entry.model && slides.length && this.cover?.isConnected) {
      const sameSlides = this.sameSlides(slides);
      const sameCatalog = this.catalogPaging && this.cover.paging && this.cover.paneId === this.paneId;
      if (sameSlides || sameCatalog) {
        this.updateCarousel(sameSlides ? this.cover.slides : slides, entry);
        if (iconForEntry(entry) === 'mime-audio') {
          const hero = this.querySelector('#saci-preview-hero');
          hero.querySelector('.saci-media-preview')?.remove();
          this.renderPlayer(hero, entry, 'audio');
        }
        this.querySelector('#saci-preview-caption').innerHTML = this.captionMarkup(entry);
        this.querySelector('#saci-preview-body').innerHTML = this.bodyMarkup(entry);
        return;
      }
    }

    host.innerHTML = `
      <div class="saci-preview-hero saci-family-${familyOf(entry)}" id="saci-preview-hero" style="--accent: ${accentOf(entry)}"></div>
      <div class="saci-preview-body" id="saci-preview-body"></div>
    `;

    const hero = this.querySelector('#saci-preview-hero');

    const icon = iconForEntry(entry);
    if(entry.model){
      this.addCarousel(hero,slides,entry);
      const panel=document.createElement('section');
      panel.className='saci-model-tools';
      hero.append(panel);
      const slide=this.cover.querySelector('.saci-cover-slide.is-active');
      const {signal}=this.modelRequest=new AbortController();
      import('../services/ModelView.js').then(m=>m.mount(entry.path,slide,panel,signal,
        ()=>globalEventBus.emit('saci:refresh'))).catch(e=>panel.textContent='Prévia 3D indisponível. '+e.message);
    } else if(entry.type==='file' && isTextLike(entry) && !entry.path.startsWith('.Trash/')){
      this.cover=null;
      this.previewText(hero,entry);
    } else if (!entry.path.startsWith('.Trash/') && (icon === 'mime-audio' || icon === 'mime-video')) {
      this.cover=null;
      if(slides.length)this.addCarousel(hero,slides,entry);
      this.renderPlayer(hero, entry, icon === 'mime-video' ? 'video' : 'audio');
    } else if (slides.length) {
      this.addCarousel(hero,slides,entry);
    } else {
      this.cover = null;
      hero.insertAdjacentHTML('beforeend', this.staticHeroMarkup(entry));
    }

    hero.insertAdjacentHTML('beforeend', `<div class="saci-preview-caption" id="saci-preview-caption">${this.captionMarkup(entry)}</div>`);
    this.querySelector('#saci-preview-body').innerHTML = this.bodyMarkup(entry);
  }

  async previewText(hero,entry){
    try{
      const {content}=await workspaceFS.preview(entry.path);
      if(!hero.isConnected)return;
      const dispose=await documentPreview(hero,content||'');
      if(hero.isConnected)this.disposeEditor=dispose;
      else dispose?.();
    }catch(error){if(hero.isConnected)hero.textContent=error.message}
  }

  async addSubtitles(media,folder) {
    for(const file of await workspaceFS.list(folder.path)){
      if(!media.isConnected)return;
      if(file.type!=='file'||!/\.(vtt|srt)$/i.test(file.name))continue;
      let text=await workspaceFS.read(file.path);
      if(/\.srt$/i.test(file.name))text='WEBVTT\n\n'+text.replace(/(\d\d:\d\d:\d\d),(\d{3})/g,'$1.$2');
      if(!text.startsWith('WEBVTT'))continue;
      const track=document.createElement('track');
      track.kind='subtitles';
      track.label=file.name.slice(0,-4);
      track.srclang=track.label.split('.').pop();
      track.src='data:text/vtt;charset=utf-8,'+encodeURIComponent(text);
      media.append(track);
    }
  }

  async renderPlayer(hero, entry, kind) {
    const controls = document.createElement('section');
    controls.className = 'saci-media-preview';
    const media = document.createElement(kind);
    media.controls = true;
    media.preload = 'metadata';
    media.setAttribute('aria-label', entry.name);
    if (kind==='video' && entry.coverFile) artwork(entry.coverFile,false).then(src=>{if(src)media.poster=src}).catch(()=>{});
    if (kind==='video' && entry.subtitles) this.addSubtitles(media,entry.subtitles).catch(()=>{});
    if (kind === 'video' && entry.src) media.poster = entry.src;
    if(kind==='audio'){
      const seek=document.createElement('input');
      seek.type='range';seek.min='0';seek.max='1000';seek.value='0';seek.disabled=true;
      seek.setAttribute('aria-label','Posição na faixa');
      media.ondurationchange=()=>seek.disabled=!(Number.isFinite(media.duration)&&media.duration>0);
      media.ontimeupdate=()=>{
        if(!seek.disabled){
          seek.value=Math.round(media.currentTime/media.duration*1000);
          seek.setAttribute('aria-valuetext',Math.floor(media.currentTime)+' segundos');
        }
      };
      seek.oninput=()=>{if(!seek.disabled)media.currentTime=media.duration*Number(seek.value)/1000;};
      controls.append(seek);
    }
    const stop = document.createElement('button');
    stop.type = 'button';
    stop.className = 'saci-action';
    stop.textContent = 'Parar';
    stop.disabled = true;
    media.addEventListener('loadedmetadata', () => { stop.disabled = false; });
    stop.addEventListener('click', () => {
      media.pause();
      media.currentTime = 0;
    });
    const status = document.createElement('small');
    status.setAttribute('role', 'status');
    media.addEventListener('error', () => { status.textContent = 'O navegador não conseguiu reproduzir esta prévia.'; });
    controls.append(media, stop, status);
    hero.insertBefore(controls,hero.querySelector('.saci-preview-caption'));
    if(!entry.path.startsWith('@') && /[.](mp3|mp2|m4a|ogg|oga|wav|flac|opus|aac|webm|mp4|m4v|ogv)$/i.test(entry.name)){
      const module=await import('/paje-ui/js/core/WorkspaceMedia.js').catch(()=>null);
      if(!controls.isConnected)return;
      if(module){
        media.crossOrigin='use-credentials';
        media.src=module.workspaceMedia(entry.path);
        return;
      }
    }
    try {
      const preview = await workspaceFS.preview(entry.path);
      if (!controls.isConnected) return;
      if (!preview.src || preview.mediaType !== kind) throw Error('Prévia indisponível para este formato.');
      media.src = preview.src;
    } catch (error) {
      if (controls.isConnected) status.textContent = error.message;
    }
  }

  /** Imagens que compõem o carrossel quando o item selecionado é uma delas. */
  slidesFor(entry) {
    if(entry.type!=='file'||entry.path.startsWith('.Trash/'))return [];
    const audio=iconForEntry(entry)==='mime-audio';
    const book=Boolean(entry.book);
    if(!entry.model&&!audio&&!book&&!isImageLike(entry))return [];
    const rows=this.gallery.filter(x=>entry.model?x.model:audio?iconForEntry(x)==='mime-audio':book?x.book:isImageLike(x));
    return (rows.some(x=>x.path===entry.path)?rows:[entry]).map(x=>({...x,content:'',src:audio?'':x.src}));
  }

  addCarousel(hero,slides,entry){
    this.cover=document.createElement('saci-cover-flow');
    hero.append(this.cover);
    this.updateCarousel(slides, entry);
  }

  updateCarousel(slides, entry) {
    const paging = entry.catalogBook ? this.catalogPaging : null;
    this.cover.setData(slides, entry.path, this.paneId, paging);
    for(const figure of this.cover.querySelectorAll('.saci-cover-slide')){
      if(!slides[Number(figure.dataset.slide)].src && !figure.querySelector('paje-symbol')){
        const symbol=document.createElement('paje-symbol');
        symbol.setAttribute('name',entry.book?'document':iconForEntry(entry)==='mime-audio'?'music':'image');
        symbol.setAttribute('size','64');
        figure.firstElementChild.append(symbol);
      }
    }
    this.fillArt(entry);
  }

  async fillArt(entry){
    const cover=this.cover;
    const {signal}=this.artRequest=new AbortController();
    const audio=iconForEntry(entry)==='mime-audio';
    for(const offset of [0,-1,1,-2,2]){
      const i=cover.index+offset;
      const row=cover.slides[i];
      if(!row||row.src||row.model&&!offset)continue;
      try{
        const src = row.catalogBook
          ? await gutenbergCover(row.catalogBook, signal)
          : await artwork(row, audio, signal);
        if(signal.aborted||!cover.isConnected)return;
        if(!src)continue;
        row.src=src;
        const figure=cover.querySelector('[data-slide="'+i+'"]');
        if(figure)figure.innerHTML=cover.slideMarkup(row);
        if(!offset)cover.applyBackdrop();
      }catch{
        if(signal.aborted)return;
        if(!offset&&!audio)cover.querySelector('.saci-cover-counter')?.setAttribute('title','Prévia indisponível');
      }
    }
  }

  sameSlides(slides) {
    const current = this.cover.paths;
    return current.length === slides.length && slides.every((slide, i) => slide.path === current[i]);
  }

  /* ------------------------------- blocos ------------------------------- */

  emptyMarkup() {
    return `
      <div class="saci-preview-empty">
        <paje-symbol name="info" size="40"></paje-symbol>
        <p>Selecione um item para ver os detalhes.</p>
        <span>Use <kbd>Ctrl</kbd> ou <kbd>Shift</kbd> para selecionar vários.</span>
      </div>
    `;
  }

  /**
   * Capa gerada para o que não é imagem: o mesmo quadro do carrossel, tingido
   * pela família do arquivo, com o ícone ilustrado do Pajé como arte.
   */
  staticHeroMarkup(entry) {
    if (entry.src) return `<img style="width:100%;max-height:220px;object-fit:contain" src="${escapeHtml(entry.src)}" alt="${escapeHtml(entry.displayName || entry.name)}">`;
    return `
      <div class="saci-cover is-generated">
        <span class="saci-cover-backdrop is-flat"></span>
        <figure class="saci-cover-slide is-active is-art">
          ${fileIconMarkup(entry, 86)}
          <figcaption class="saci-cover-sheen"></figcaption>
        </figure>
      </div>
    `;
  }

  captionMarkup(entry) {
    return `
      <h4 class="saci-preview-name">${escapeHtml(entry.displayName || entry.name)}</h4>
      <span class="saci-preview-kind">${escapeHtml(kindOf(entry))}</span>
      ${entry.starred ? '<span class="saci-preview-star">★ Favorito</span>' : ''}
    `;
  }

  bodyMarkup(entry) {
    if (entry.book) {
      const localPath = entry.catalogBook ? entry.catalogBook.path : entry.path;
      return `
        <dl class="saci-meta">
          ${this.metaRow('Formato', 'EPUB')}
          ${entry.book.author ? this.metaRow('Autor', escapeHtml(entry.book.author)) : ''}
          ${entry.book.source ? this.metaRow('Origem', escapeHtml(entry.book.source)) : ''}
          ${entry.book.subject ? this.metaRow('Assunto', escapeHtml(entry.book.subject)) : ''}
          ${entry.size ? this.metaRow('Tamanho', formatBytes(entry.size)) : ''}
        </dl>
        ${localPath ? `<div class="saci-meta-path">
          <span class="paje-text-muted">Caminho</span><code>${escapeHtml('~/' + localPath)}</code>
        </div>
        <button type="button" class="saci-action" data-action="open-book">
          <paje-symbol name="external" size="16"></paje-symbol><span>Abrir livro</span>
        </button>` : ''}
      `;
    }
    return `
      ${this.projectMarkup(entry)}

      <dl class="saci-meta">
        ${entry.type === 'dir' && entry.childCount != null ? this.metaRow('Conteúdo', pluralize(entry.childCount, 'item', 'itens')) : ''}
        ${this.metaRow('Tamanho', formatBytes(entry.size))}
        ${entry.dimensions ? this.metaRow('Dimensões', entry.dimensions) : ''}
        ${entry.duration ? this.metaRow('Duração', entry.duration) : ''}
        ${this.metaRow('Modificado', formatDateFull(entry.mtime))}
        ${this.metaRow('Proprietário', entry.owner)}
        ${this.metaRow('Permissões', `<code>${escapeHtml(entry.permissions)}</code>`)}
      </dl>

      <div class="saci-meta-path">
        <span class="paje-text-muted">Caminho</span>
        <code>${escapeHtml(entry.path ? `~/${entry.path}` : '~')}</code>
      </div>

      ${entry.path&&(entry.type==='file'||!entry.path.startsWith('@'))?'<section class="saci-tag-section"><header><strong>Tags</strong><button type="button" class="saci-icon-btn" data-action="tags" title="Editar tags"><paje-symbol name="edit" size="15"></paje-symbol></button></header><div class="saci-tag-chips">'+(entry.tags||[]).map(tag=>{const color=entry.tagStyles?.find(t=>t.name===tag)?.color;return '<span>'+(/^#[0-9a-f]{6}$/i.test(color)?'<i style="display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:5px;background:'+color+'"></i>':'')+escapeHtml(tag)+'</span>'}).join('')+'</div></section>':''}

      ${this.actionsMarkup(false, entry)}
    `;
  }

  /**
   * Cartão do projeto reconhecido na pasta: tipo, marcos encontrados e o
   * comando que o backend executará (saci.md).
   */
  projectMarkup(entry) {
    const project = detectProject(entry);
    if (!project) return '';

    return `
      <section class="saci-project-card" style="--accent: ${project.accent}">
        <header class="saci-project-head">
          <paje-icon name="${project.icon}" size="30"></paje-icon>
          <div class="saci-project-title">
            <strong>${escapeHtml(project.label)}</strong>
            <span>${escapeHtml(project.hints.slice(0, 3).join(' · ')) || 'projeto detectado'}</span>
          </div>
          ${project.git ? '<span class="saci-project-git">git</span>' : ''}
        </header>

        ${project.run ? `
          <div class="saci-project-run">
            <button type="button" class="saci-project-play" data-action="run" data-command="${escapeHtml(project.run.command)}">
              <paje-symbol name="play" size="14"></paje-symbol>
              <span>${escapeHtml(project.run.label)}</span>
            </button>
            <button type="button" class="saci-project-stop" data-action="stop" title="Parar" disabled>
              <paje-symbol name="stop" size="13"></paje-symbol>
            </button>
          </div>
        ` : ''}
      </section>
    `;
  }

  multiMarkup() {
    const folders = this.entries.filter(entry => entry.type === 'dir').length;
    const files = this.entries.length - folders;
    const total = this.entries.reduce((sum, entry) => sum + (entry.size || 0), 0);

    return `
      <div class="saci-preview-hero is-multi">
        <div class="saci-multi-stack">
          ${this.entries.slice(0, 3).map((entry, index) => `
            <span class="saci-multi-card" style="--index: ${index}; --accent: ${accentOf(entry)}">
              ${fileIconMarkup(entry, 34)}
            </span>
          `).join('')}
        </div>
        <div class="saci-preview-caption">
          <h4>${pluralize(this.entries.length, 'item selecionado', 'itens selecionados')}</h4>
          <span class="saci-preview-kind">${formatBytes(total)} no total</span>
        </div>
      </div>

      <div class="saci-preview-body">
        <dl class="saci-meta">
          ${this.metaRow('Pastas', String(folders))}
          ${this.metaRow('Arquivos', String(files))}
          ${this.metaRow('Tamanho somado', formatBytes(total))}
        </dl>

        <div class="saci-preview-list">
          ${this.entries.slice(0, 12).map(entry => `
            <div class="saci-preview-list-item">
              ${fileIconMarkup(entry, 18)}
              <span>${escapeHtml(entry.displayName || entry.name)}</span>
            </div>
          `).join('')}
          ${this.entries.length > 12 ? `<div class="saci-preview-list-more">+ ${this.entries.length - 12} outros</div>` : ''}
        </div>

        ${this.actionsMarkup(true)}
      </div>
    `;
  }

  metaRow(label, value) {
    return `
      <div class="saci-meta-row">
        <dt>${escapeHtml(label)}</dt>
        <dd>${value}</dd>
      </div>
    `;
  }

  actionsMarkup(isMulti, entry) {
    if (this.entries.length && this.entries.every(item => item.path.startsWith('.Trash/'))) {
      return `<div class="saci-preview-actions">
        <button type="button" class="saci-action" data-action="restore">Restaurar</button>
        <button type="button" class="saci-action is-danger" data-action="delete">Excluir definitivamente</button>
      </div>`;
    }
    return `
      <div class="saci-preview-actions">
        ${isMulti ? '' : `
          <button type="button" class="saci-action" data-action="open">
            <paje-symbol name="chevron-right" size="16"></paje-symbol><span>Abrir</span>
          </button>
          <button type="button" class="saci-action" data-action="rename">
            <paje-symbol name="edit" size="16"></paje-symbol><span>Renomear</span>
          </button>
          <button type="button" class="saci-action" data-action="star">
            <paje-symbol name="star" size="16"></paje-symbol><span>${entry?.starred ? 'Desfavoritar' : 'Favoritar'}</span>
          </button>
          <button type="button" class="saci-action" data-action="copy-path">
            <paje-symbol name="share" size="16"></paje-symbol><span>Copiar caminho</span>
          </button>
        `}
        <button type="button" class="saci-action is-danger" data-action="trash">
          <paje-symbol name="trash" size="16"></paje-symbol><span>Mover para a lixeira</span>
        </button>
      </div>
    `;
  }

  /* ------------------------------- eventos ------------------------------- */

  setupEvents() {
    // Delegação: o conteúdo é redesenhado a cada seleção, os ouvintes não.
    this.listen(this, 'click', (event) => {
      const button = event.target.closest('[data-action]');
      if (!button) return;
      if (button.dataset.action === 'open-book') {
        const book = this.activeEntry;
        const path = book?.catalogBook ? book.catalogBook.path : book?.path;
        if (path) globalEventBus.emit('saci:open-file', { path });
        return;
      }
      if (!this.entries.length) return;

      const paths = this.entries.map(entry => entry.path);
      const first = this.entries[0];

      switch (button.dataset.action) {
        case 'restore': globalEventBus.emit('saci:restore-items', { paths }); break;
        case 'delete': globalEventBus.emit('saci:delete-items', { paths }); break;
        case 'open': globalEventBus.emit('saci:open-entry', first); break;
        case 'tags': return globalEventBus.emit('saci:edit-tags',first);
        case 'rename': globalEventBus.emit('saci:rename-item', { path: first.path }); break;
        case 'star': globalEventBus.emit('saci:star-items', { paths }); break;
        case 'copy-path': globalEventBus.emit('saci:copy-path', { path: first.path }); break;
        case 'trash': globalEventBus.emit('saci:trash-items', { paths }); break;
        case 'run': globalEventBus.emit('saci:run-project', { path: first.path, command: button.dataset.command }); break;
        case 'stop': globalEventBus.emit('saci:stop-project', { path: first.path }); break;
      }
    });

    saciState.subscribe('previewOpen', () => this.renderContent());
    globalEventBus.on('saci:selection-changed', ({ entries, gallery, paneId, path, catalogPaging }) => {
      this.path = path || '';
      this.catalogPaging = catalogPaging || null;
      this.entries = entries || [];
      this.gallery = gallery || [];
      this.paneId = paneId || 'primary';
      this.renderContent();
    });
  }
}

if (!customElements.get('saci-preview-panel')) {
  customElements.define('saci-preview-panel', SaciPreviewPanel);
}
