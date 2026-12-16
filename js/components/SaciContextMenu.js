/**
 * Saci File Manager — <saci-context-menu>
 * Menu de contexto reutilizável, posicionado no cursor e com navegação por teclado.
 */

import { PajeElement } from '../../../../paje-ui/js/core/PajeElement.js';
import { escapeHtml } from '../services/Formatters.js';

export class SaciContextMenu extends PajeElement {
  /**
   * Abre o menu no ponto informado.
   * @param {number} x
   * @param {number} y
   * @param {Array<{label?: string, icon?: string, shortcut?: string, action?: Function, danger?: boolean, disabled?: boolean, separator?: boolean, title?: string}>} items
   */
  static open(x, y, items = []) {
    SaciContextMenu.closeAll();
    if (!items.length) return null;

    const menu = document.createElement('saci-context-menu');
    menu.items = items;
    menu.anchor = { x, y };
    document.body.appendChild(menu);
    return menu;
  }

  static closeAll() {
    document.querySelectorAll('saci-context-menu').forEach(menu => menu.remove());
  }

  constructor() {
    super();
    this.items = [];
    this.anchor = { x: 0, y: 0 };
  }

  render() {
    this.className = 'saci-context-menu';
    this.style.maxHeight='calc(100vh - 16px)';
    this.style.overflowY='auto';

    this.innerHTML = this.items.map((item, index) => {
      if (item.separator) return '<div class="saci-menu-separator"></div>';
      if (item.title) return `<div class="saci-menu-title">${escapeHtml(item.title)}</div>`;

      const classes = ['saci-menu-item'];
      if (item.danger) classes.push('is-danger');
      if (item.disabled) classes.push('is-disabled');

      return `
        <button type="button" class="${classes.join(' ')}" data-index="${index}" ${item.disabled ? 'disabled' : ''}>
          <span class="saci-menu-icon">${/^#[0-9a-f]{6}$/i.test(item.color)?'<i style="display:inline-block;width:10px;height:10px;border-radius:50%;background:'+item.color+'"></i>':item.icon ? `<paje-symbol name="${item.icon}" size="16"></paje-symbol>` : ''}</span>
          <span class="saci-menu-label">${escapeHtml(item.label || '')}</span>
          ${item.shortcut ? `<kbd class="saci-menu-shortcut">${escapeHtml(item.shortcut)}</kbd>` : ''}
        </button>
      `;
    }).join('');

    this.position();
  }

  /** Mantém o menu inteiramente dentro da janela. */
  position() {
    this.style.visibility = 'hidden';
    requestAnimationFrame(() => {
      const rect = this.getBoundingClientRect();
      const margin = 8;
      const left = Math.min(this.anchor.x, window.innerWidth - rect.width - margin);
      const top = Math.min(this.anchor.y, window.innerHeight - rect.height - margin);

      this.style.left = `${Math.max(margin, left)}px`;
      this.style.top = `${Math.max(margin, top)}px`;
      this.style.visibility = 'visible';
      this.classList.add('is-open');
    });
  }

  setupEvents() {
    this.querySelectorAll('.saci-menu-item').forEach(button => {
      this.listen(button, 'click', () => {
        const item = this.items[Number(button.dataset.index)];
        this.remove();
        if (item && typeof item.action === 'function') item.action();
      });
    });

    // Um único clique fora — ou qualquer tecla de escape — encerra o menu.
    this.listen(document, 'pointerdown', (event) => {
      if (!this.contains(event.target)) this.remove();
    }, { capture: true });

    this.listen(window, 'blur', () => this.remove());
    this.listen(window, 'resize', () => this.remove());

    this.listen(document, 'keydown', (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        this.remove();
        return;
      }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;

      event.preventDefault();
      const buttons = [...this.querySelectorAll('.saci-menu-item:not(.is-disabled)')];
      if (!buttons.length) return;

      const current = buttons.indexOf(document.activeElement);
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const next = (current + step + buttons.length) % buttons.length;
      buttons[next].focus();
    }, { capture: true });
  }
}

if (!customElements.get('saci-context-menu')) {
  customElements.define('saci-context-menu', SaciContextMenu);
}
