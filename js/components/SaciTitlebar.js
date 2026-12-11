/**
 * Saci File Manager — <saci-titlebar>
 * Barra de janela do Tribo OS: identidade, abas de navegação e controles de janela.
 */

import { PajeElement } from '../../../../paje-ui/js/core/PajeElement.js';
import { globalEventBus } from '../../../../paje-ui/js/core/EventBus.js';
import { saciState } from '../services/SaciState.js';
import { escapeHtml } from '../services/Formatters.js';

export class SaciTitlebar extends PajeElement {
  constructor() {
    super();
    this.tabs = [];
    this.activeTabId = null;
  }

  render() {
    this.innerHTML = `
      <div class="saci-titlebar paje-topbar">
        <div class="saci-titlebar-brand">
          <img class="saci-brand-mark" src="./image/logo/logo.png" alt="" />
          <div class="saci-brand-text">
            <strong>Saci</strong>
            <span>Gerenciador de Arquivos</span>
          </div>
        </div>

        <div class="saci-tabstrip paje-tab-group" id="saci-tabstrip" role="tablist"></div>

        <div class="saci-titlebar-actions paje-tab-group">
          <button type="button" class="saci-icon-btn" id="btn-theme" title="Alternar tema claro/escuro">
            <paje-symbol name="theme" size="16"></paje-symbol>
          </button>
          <button type="button" class="saci-icon-btn" id="btn-shortcuts" title="Atalhos de teclado (F1)">
            <paje-symbol name="keyboard" size="16"></paje-symbol>
          </button>
          <div class="saci-window-controls hidden">
            <button type="button" class="saci-win-btn is-min" data-window="minimize" title="Minimizar"></button>
            <button type="button" class="saci-win-btn is-max" data-window="maximize" title="Maximizar"></button>
            <button type="button" class="saci-win-btn is-close" data-window="close" title="Fechar"></button>
          </div>
        </div>
      </div>
    `;

    this.renderTabs();
  }

  renderTabs() {
    const strip = this.querySelector('#saci-tabstrip');
    if (!strip) return;

    const closable = this.tabs.length > 1;

    strip.innerHTML = `
      ${this.tabs.map(tab => `
        <div class="saci-tab paje-tab ${tab.id === this.activeTabId ? 'is-active' : ''}"
             data-tab="${tab.id}" role="tab" tabindex="0"
             aria-selected="${tab.id === this.activeTabId}" title="${escapeHtml(tab.title)}">
          <paje-symbol name="${tab.icon || 'tab'}" size="14"></paje-symbol>
          <span class="saci-tab-label paje-tab-label">${escapeHtml(tab.title)}</span>
          ${closable ? `<button type="button" class="saci-tab-close paje-tab-close" data-close="${tab.id}" title="Fechar aba">✕</button>` : ''}
        </div>
      `).join('')}
      <button type="button" class="saci-tab-new paje-tab-tool" id="btn-new-tab" title="Nova aba (Ctrl+T)">+</button>
    `;

    this.bindTabEvents();
  }

  bindTabEvents() {
    this.querySelectorAll('.saci-tab').forEach(tab => {
      this.listen(tab, 'click', () => {
        globalEventBus.emit('saci:tab-select', tab.dataset.tab);
      });
      this.listen(tab, 'keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          globalEventBus.emit('saci:tab-select', tab.dataset.tab);
        }
      });
      // Botão do meio fecha a aba, como em navegadores.
      this.listen(tab, 'auxclick', (event) => {
        if (event.button === 1) {
          event.preventDefault();
          globalEventBus.emit('saci:tab-close', tab.dataset.tab);
        }
      });
    });

    this.querySelectorAll('.saci-tab-close').forEach(button => {
      this.listen(button, 'click', (event) => {
        event.stopPropagation();
        globalEventBus.emit('saci:tab-close', button.dataset.close);
      });
    });

    this.listen(this.querySelector('#btn-new-tab'), 'click', () => {
      globalEventBus.emit('saci:tab-new');
    });
  }

  setupEvents() {
    globalEventBus.on('saci:tabs-changed', ({ tabs, activeId }) => {
      this.tabs = tabs;
      this.activeTabId = activeId;
      this.renderTabs();
    });

    this.listen(this.querySelector('#btn-theme'), 'click', () => {
      const next = saciState.get('theme') === 'dark' ? 'light' : 'dark';
      if(parent!==window) parent.postMessage({type:'paje:theme-change',theme:next},'http://127.0.0.1:8000');
      else saciState.set('theme', next);
    });

    this.listen(this.querySelector('#btn-shortcuts'), 'click', () => {
      globalEventBus.emit('saci:toggle-shortcuts');
    });

    this.querySelectorAll('[data-window]').forEach(button => {
      this.listen(button, 'click', () => {
        globalEventBus.emit('saci:window-action', button.dataset.window);
      });
    });
  }
}

if (!customElements.get('saci-titlebar')) {
  customElements.define('saci-titlebar', SaciTitlebar);
}
