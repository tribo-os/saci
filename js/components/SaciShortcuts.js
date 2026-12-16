/**
 * Saci File Manager — <saci-shortcuts>
 * Sobreposição com o mapa de atalhos de teclado do Saci (F1).
 */

import { PajeElement } from '../../../../paje-ui/js/core/PajeElement.js';
import { globalEventBus } from '../../../../paje-ui/js/core/EventBus.js';

const GROUPS = [
  {
    title: 'Navegação',
    items: [
      ['Alt + ←', 'Voltar'],
      ['Alt + →', 'Avançar'],
      ['Alt + ↑ / Backspace', 'Pasta superior'],
      ['Ctrl + L', 'Editar o caminho'],
      ['Ctrl + F', 'Buscar'],
      ['F5', 'Recarregar']
    ]
  },
  {
    title: 'Exibição',
    items: [
      ['Ctrl + 1', 'Ícones'],
      ['Ctrl + 2', 'Lista'],
      ['Ctrl + 3', 'Detalhes'],
      ['Ctrl + 4', 'Colunas'],
      ['F3', 'Tela dividida'],
      ['F4', 'Terminal integrado'],
      ['F7', 'Painel de detalhes'],
      ['F9', 'Barra lateral']
    ]
  },
  {
    title: 'Arquivos',
    items: [
      ['Enter', 'Abrir'],
      ['F2', 'Renomear'],
      ['Delete', 'Mover para a lixeira'],
      ['Shift + Delete', 'Excluir definitivamente'],
      ['Ctrl + C / X / V', 'Copiar, recortar e colar'],
      ['Ctrl + Shift + V', 'Histórico de arquivos e pastas'],
      ['Ctrl + D', 'Duplicar'],
      ['Ctrl + A', 'Selecionar tudo'],
      ['Ctrl + Shift + N', 'Nova pasta']
    ]
  },
  {
    title: 'Abas',
    items: [
      ['Ctrl + T', 'Nova aba'],
      ['Ctrl + W', 'Fechar aba'],
      ['Ctrl + Tab', 'Próxima aba']
    ]
  }
];

export class SaciShortcuts extends PajeElement {
  static toggle() {
    const existing = document.querySelector('saci-shortcuts');
    if (existing) {
      existing.remove();
      return;
    }
    document.body.appendChild(document.createElement('saci-shortcuts'));
  }

  render() {
    this.className = 'saci-dialog-backdrop';
    this.innerHTML = `
      <div class="saci-shortcuts" role="dialog" aria-modal="true" aria-label="Atalhos de teclado">
        <header class="saci-dialog-header">
          <span class="saci-dialog-icon"><paje-symbol name="keyboard" size="22"></paje-symbol></span>
          <h4 class="saci-dialog-title">Atalhos de teclado</h4>
          <button type="button" class="saci-icon-btn" data-close title="Fechar"><paje-symbol name="close" size="16"></paje-symbol></button>
        </header>

        <div class="saci-shortcuts-grid">
          ${GROUPS.map(group => `
            <section>
              <h5>${group.title}</h5>
              ${group.items.map(([keys, description]) => `
                <div class="saci-shortcut-row">
                  <kbd>${keys}</kbd>
                  <span>${description}</span>
                </div>
              `).join('')}
            </section>
          `).join('')}
        </div>
      </div>
    `;
  }

  setupEvents() {
    this.listen(this.querySelector('[data-close]'), 'click', () => this.remove());
    this.listen(this, 'pointerdown', (event) => {
      if (event.target === this) this.remove();
    });
    this.listen(document, 'keydown', (event) => {
      if (event.key === 'Escape' && this.isConnected) {
        event.preventDefault();
        event.stopPropagation();
        this.remove();
      }
    }, { capture: true });
  }
}

if (!customElements.get('saci-shortcuts')) {
  customElements.define('saci-shortcuts', SaciShortcuts);
}

globalEventBus.on('saci:toggle-shortcuts', () => SaciShortcuts.toggle());
