/**
 * Saci File Manager — <saci-status-bar>
 * Rodapé com contagem de itens, estado da área de transferência e controles de exibição.
 */

import { PajeElement } from '../../../../paje-ui/js/core/PajeElement.js';
import { globalEventBus } from '../../../../paje-ui/js/core/EventBus.js';
import { saciState } from '../services/SaciState.js';
import { workspaceFS } from '../services/WorkspaceFS.js';
import { formatBytes, pluralize } from '../services/Formatters.js';

export class SaciStatusBar extends PajeElement {
  constructor() {
    super();
    this.total = 0;
    this.selected = [];
  }

  render() {
    this.innerHTML = `
      <div class="saci-statusbar">
        <div class="saci-status-left">
          <paje-symbol name="folder" size="14"></paje-symbol>
          <span id="saci-status-count">0 itens</span>
          <span class="saci-status-sep" id="saci-status-sel-sep" hidden>·</span>
          <span id="saci-status-selection" class="saci-status-accent" hidden></span>
        </div>

        <div class="saci-status-center">
          <span id="saci-status-clipboard" class="saci-status-chip" hidden></span>
        </div>

        <div class="saci-status-right">
          <span id="saci-status-free" class="saci-status-muted">--</span>
          <div class="saci-zoom" id="saci-zoom">
            <paje-symbol name="zoom-out" size="14"></paje-symbol>
            <input type="range" id="saci-zoom-range" min="72" max="168" step="8"
                   value="${saciState.get('tileSize')}" aria-label="Tamanho dos ícones" />
            <paje-symbol name="zoom-in" size="14"></paje-symbol>
          </div>
        </div>
      </div>
    `;
  }

  update() {
    const count = this.querySelector('#saci-status-count');
    const selection = this.querySelector('#saci-status-selection');
    const separator = this.querySelector('#saci-status-sel-sep');

    if (count) count.textContent = pluralize(this.total, 'item', 'itens');

    const hasSelection = this.selected.length > 0;
    if (separator) separator.hidden = !hasSelection;
    if (selection) {
      selection.hidden = !hasSelection;
      if (hasSelection) {
        const bytes = this.selected.reduce((sum, entry) => sum + (entry.size || 0), 0);
        selection.textContent = `${pluralize(this.selected.length, 'selecionado', 'selecionados')} (${formatBytes(bytes)})`;
      }
    }
  }

  updateClipboard() {
    const chip = this.querySelector('#saci-status-clipboard');
    if (!chip) return;

    const clipboard = saciState.get('clipboard');
    chip.hidden = !clipboard;
    if (clipboard) {
      const verb = clipboard.mode === 'cut' ? 'recortado(s)' : 'copiado(s)';
      chip.textContent = `${clipboard.paths.length} ${verb} — Ctrl+V para colar`;
    }
  }

  async updateStorage() {
    const free = this.querySelector('#saci-status-free');
    if (!free) return;
    const usage = await workspaceFS.usage();
    free.textContent = `${formatBytes(usage.free)} livres`;
  }

  setupEvents() {
    const range = this.querySelector('#saci-zoom-range');
    this.listen(range, 'input', () => saciState.set('tileSize', Number(range.value)));

    const zoom = this.querySelector('#saci-zoom');
    const syncZoomVisibility = () => {
      zoom.classList.toggle('is-disabled', saciState.get('viewMode') !== 'grid');
    };
    syncZoomVisibility();
    saciState.subscribe('viewMode', syncZoomVisibility);
    saciState.subscribe('tileSize', ({ value }) => { range.value = value; });
    saciState.subscribe('clipboard', () => this.updateClipboard());

    globalEventBus.on('saci:selection-changed', ({ entries, total, paneId }) => {
      if (paneId && paneId !== 'primary' && !saciState.get('splitView')) return;
      this.total = total ?? this.total;
      this.selected = entries || [];
      this.update();
    });

    globalEventBus.on('saci:fs-changed', () => this.updateStorage());

    this.update();
    this.updateClipboard();
    this.updateStorage();
  }
}

if (!customElements.get('saci-status-bar')) {
  customElements.define('saci-status-bar', SaciStatusBar);
}
