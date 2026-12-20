/**
 * Saci File Manager — <saci-cover-flow>
 *
 * Carrossel de capas para a pré-visualização de imagens, no espírito da tela
 * "tocando agora" de um player de música: a própria imagem ativa, desfocada,
 * ilumina o fundo; as vizinhas aparecem de perfil em perspectiva.
 *
 * O componente é de apresentação — ele não muda o sistema de arquivos, apenas
 * pede a troca de seleção ao painel de onde as imagens vieram.
 */

import { PajeElement } from '../../../../paje-ui/js/core/PajeElement.js';
import { globalEventBus } from '../../../../paje-ui/js/core/EventBus.js';
import { accentOf } from '../services/FileIcons.js';
import { escapeHtml } from '../services/Formatters.js';

/** Deslocamentos além deste limite saem de cena. */
const VISIBLE_NEIGHBOURS = 2;
/** Arrasto mínimo, em pixels, para avançar uma capa. */
const DRAG_THRESHOLD = 38;

export class SaciCoverFlow extends PajeElement {
  constructor() {
    super();
    /** @type {Array<object>} Entradas de imagem exibidas. */
    this.slides = [];
    this.index = 0;
    this.paneId = 'primary';
    this.paging = null;
    this.dragging = null;
  }

  get paths() {
    return this.slides.map(slide => slide.path);
  }

  get current() {
    return this.slides[this.index] || null;
  }

  render() {
    this.innerHTML = `
      <div class="saci-cover" tabindex="0" role="group" aria-label="Capas da pasta">
        <div class="saci-cover-backdrop" id="cover-backdrop"></div>
        <div class="saci-cover-stage" id="cover-stage"></div>

        <button type="button" class="saci-cover-nav is-prev" data-step="-1" title="Imagem anterior" aria-label="Imagem anterior">
          <paje-symbol name="back" size="15"></paje-symbol>
        </button>
        <button type="button" class="saci-cover-nav is-next" data-step="1" title="Próxima imagem" aria-label="Próxima imagem">
          <paje-symbol name="forward" size="15"></paje-symbol>
        </button>

        <span class="saci-cover-counter" id="cover-counter" aria-live="polite"></span>
      </div>

      <div class="saci-cover-dots" id="cover-dots"></div>
    `;
  }

  /**
   * Define o conjunto de capas e qual está ativa.
   * Reconstrói o palco só quando a lista muda, para que a troca de capa anime.
   * @param {Array<object>} slides
   * @param {string} activePath
   * @param {string} paneId
   * @param {{page: number, lastPage?: number, hasNext: boolean}|null} paging
   */
  setData(slides, activePath, paneId = 'primary', paging = null) {
    this.paneId = paneId;
    this.paging = paging;

    const changed = slides.length !== this.slides.length
      || slides.some((slide, i) => slide.path !== this.slides[i]?.path);

    this.slides = slides;
    if (changed) this.buildStage();
    this.setActive(activePath);
  }

  buildStage() {
    const stage = this.querySelector('#cover-stage');
    const dots = this.querySelector('#cover-dots');
    if (!stage) return;

    stage.innerHTML = this.slides.map((slide, i) => `
      <figure class="saci-cover-slide" data-slide="${i}" title="${escapeHtml(slide.displayName || slide.name)}">
        ${this.slideMarkup(slide)}
        <figcaption class="saci-cover-sheen"></figcaption>
      </figure>
    `).join('');

    if (dots) {
      dots.innerHTML = this.slides.length > 1
        ? this.slides.map((slide, i) => `
            <button type="button" class="saci-cover-dot" data-dot="${i}"
                    title="${escapeHtml(slide.displayName || slide.name)}" aria-label="${escapeHtml(slide.displayName || slide.name)}"></button>
          `).join('')
        : '';
    }

    this.classList.toggle('is-single', this.slides.length <= 1);
  }

  slideMarkup(slide) {
    if (slide.src) {
      return `<img src="${escapeHtml(slide.src)}" alt="${escapeHtml(slide.displayName || slide.name)}" loading="lazy" decoding="async" />`;
    }
    if (slide.content && slide.content.trim().startsWith('<svg')) {
      return `<div class="saci-cover-vector">${slide.content}</div>`;
    }
    return '<div class="saci-cover-vector"></div>';
  }

  /** @param {string|number} target Caminho ou índice da capa ativa. */
  setActive(target) {
    const index = typeof target === 'number'
      ? target
      : this.slides.findIndex(slide => slide.path === target);

    this.index = Math.max(0, Math.min(this.slides.length - 1, index === -1 ? 0 : index));
    this.applyLayout();
  }

  /**
   * Distribui as capas em perspectiva a partir da distância até a ativa.
   * O afastamento cresce menos que a largura para que as vizinhas apenas
   * espiem por trás da capa central, como num mostruário de discos.
   */
  applyLayout() {
    this.querySelectorAll('.saci-cover-slide').forEach((element, i) => {
      const offset = i - this.index;
      const distance = Math.abs(offset);
      const beyond = distance > VISIBLE_NEIGHBOURS;
      // 64% da largura da própria capa mantém a vizinha imediata dentro do
      // quadro (e clicável); a seguinte fica como uma lasca de profundidade.
      const shift = Math.sign(offset) * (distance === 0 ? 0 : 64 + (distance - 1) * 28);

      element.style.transform = beyond
        ? `translateX(${Math.sign(offset) * 130}%) scale(0.4)`
        : `translateX(${shift}%) scale(${[1, 0.78, 0.62][distance]}) rotateY(${distance === 0 ? 0 : -Math.sign(offset) * 26}deg)`;
      element.style.opacity = beyond ? '0' : String([1, 0.62, 0.24][distance]);
      element.style.zIndex = String(10 - distance);
      element.style.pointerEvents = beyond ? 'none' : 'auto';
      element.classList.toggle('is-active', offset === 0);
    });

    this.querySelectorAll('.saci-cover-dot').forEach((dot, i) => {
      dot.classList.toggle('is-active', i === this.index);
    });

    const counter = this.querySelector('#cover-counter');
    if (counter) {
      const position = `${this.index + 1} / ${this.slides.length}`;
      const page = this.paging?.page;
      const last = this.paging?.lastPage;
      counter.textContent = page ? `${position} · Página ${page}${last > 1 ? ' de ' + last : ''}` : position;
      counter.hidden = !page && this.slides.length <= 1;
    }

    this.applyBackdrop();
    this.syncNav();
  }

  /** O fundo é a própria capa desfocada — a "luz" que o player projeta. */
  applyBackdrop() {
    const backdrop = this.querySelector('#cover-backdrop');
    const slide = this.current;
    if (!backdrop || !slide) return;

    if (slide.src) {
      backdrop.style.backgroundImage = `url("${slide.src}")`;
      backdrop.classList.remove('is-flat');
    } else {
      backdrop.style.backgroundImage = 'none';
      backdrop.style.setProperty('--accent', accentOf(slide));
      backdrop.classList.add('is-flat');
    }
  }

  canTurnPage(step) {
    return step < 0 ? this.paging?.page > 1 : Boolean(this.paging?.hasNext);
  }

  syncNav() {
    const hideNavigation = this.slides.length <= 1 && !this.canTurnPage(-1) && !this.canTurnPage(1);
    this.querySelectorAll('.saci-cover-nav').forEach(button => {
      const step = Number(button.dataset.step);
      const boundary = this.slides[this.index + step] === undefined;
      const pageAvailable = this.canTurnPage(step);
      button.hidden = hideNavigation;
      const label = boundary && pageAvailable ? (step < 0 ? 'Página anterior' : 'Próxima página')
        : (step < 0 ? 'Capa anterior' : 'Próxima capa');
      button.title = label;
      button.setAttribute('aria-label', label);
      button.setAttribute('aria-disabled', String(Boolean(this.paging) && boundary && !pageAvailable));
    });
  }

  /** Move a seleção; o painel de arquivos também controla as páginas do catálogo. */
  go(index) {
    if (index < 0 || index >= this.slides.length) {
      const step = index < 0 ? -1 : 1;
      if (this.canTurnPage(step)) {
        globalEventBus.emit('saci:catalog-page', { paneId: this.paneId, step });
      }
      return;
    }
    const next = this.slides[index];
    if (next.path === this.current?.path) return;
    globalEventBus.emit('saci:select-path', { paneId: this.paneId, path: next.path });
  }

  setupEvents() {
    this.listen(this, 'click', (event) => {
      if (this.dragging?.moved) return;

      const step = event.target.closest('[data-step]');
      if (step) return this.go(this.index + Number(step.dataset.step));

      const dot = event.target.closest('[data-dot]');
      if (dot) return this.go(Number(dot.dataset.dot));

      const slide = event.target.closest('[data-slide]');
      if (!slide) return;

      const position = Number(slide.dataset.slide);
      if (position === this.index) {
        if (this.current && !this.current.book) globalEventBus.emit('saci:open-file', this.current);
      } else {
        this.go(position);
      }
    });

    this.listen(this, 'keydown', (event) => {
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        this.go(this.index - 1);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        this.go(this.index + 1);
      } else if (event.key === 'Enter' && this.current && !this.current.book) {
        event.preventDefault();
        globalEventBus.emit('saci:open-file', this.current);
      }
    });

    this.listen(this, 'pointerdown', (event) => {
      if (!event.target.closest('.saci-cover-stage')) return;
      this.dragging = { x: event.clientX, moved: false };
    });

    this.listen(window, 'pointermove', (event) => {
      if (!this.dragging) return;
      const delta = event.clientX - this.dragging.x;
      if (Math.abs(delta) < DRAG_THRESHOLD) return;

      this.dragging.moved = true;
      this.dragging.x = event.clientX;
      this.go(this.index + (delta < 0 ? 1 : -1));
    });

    this.listen(window, 'pointerup', () => {
      // O clique dispara logo após o pointerup; o sinalizador sobrevive a ele.
      if (this.dragging?.moved) {
        setTimeout(() => { this.dragging = null; }, 0);
      } else {
        this.dragging = null;
      }
    });
  }
}

if (!customElements.get('saci-cover-flow')) {
  customElements.define('saci-cover-flow', SaciCoverFlow);
}
