/**
 * Saci File Manager — <saci-viewer>
 * Visualizador rápido de arquivos (Enter ou duplo clique) para imagens, texto e código.
 */

import { PajeElement } from '../../../../paje-ui/js/core/PajeElement.js';
import { fileIconMarkup, iconForEntry, kindOf, isTextLike, isImageLike } from '../services/FileIcons.js';
import { workspaceFS } from '../services/WorkspaceFS.js';
import { globalEventBus } from '../../../../paje-ui/js/core/EventBus.js';
import { formatBytes, formatDate, escapeHtml } from '../services/Formatters.js';

export class SaciViewer extends PajeElement {
  /**
   * @param {object} entry Entrada retornada pelo WorkspaceFS.
   */
  static open(entry) {
    document.querySelectorAll('saci-viewer').forEach(viewer => viewer.remove());
    const viewer = document.createElement('saci-viewer');
    viewer.entry = entry;
    document.body.appendChild(viewer);
    return viewer;
  }

  constructor() {
    super();
    this.entry = null;
  }

  render() {
    const entry = this.entry;
    if (!entry) return;

    this.className = 'saci-dialog-backdrop';
    this.innerHTML = `
      <div class="saci-viewer" role="dialog" aria-modal="true" aria-label="${escapeHtml(entry.name)}">
        <header class="saci-viewer-head">
          ${fileIconMarkup(entry, 20)}
          <div class="saci-viewer-title">
            <strong>${escapeHtml(entry.name)}</strong>
            <span>${escapeHtml(kindOf(entry))} · ${formatBytes(entry.size)} · ${formatDate(entry.mtime)}</span>
          </div>
          ${typeof entry.content==='string'&&!entry.src&&!entry.mediaType?'<button type="button" class="saci-icon-btn" data-edit title="Editar texto"><paje-symbol name="edit" size="16"></paje-symbol></button>':''}
          <button type="button" class="saci-icon-btn" data-close title="Fechar (Esc)"><paje-symbol name="close" size="16"></paje-symbol></button>
        </header>
        <div class="saci-viewer-body">${this.bodyMarkup(entry)}</div>
      </div>
    `;
  }

  bodyMarkup(entry) {
    if (entry.mediaType === 'audio' || entry.mediaType === 'video') {
      return `<div style="display:grid;gap:12px;width:100%"><${entry.mediaType} style="width:100%;max-height:65vh" controls preload="metadata" src="${escapeHtml(entry.src)}"></${entry.mediaType}>
        <button type="button" class="saci-action" data-player>Abrir no ${entry.mediaType === 'audio' ? 'Uirapuru' : 'Boitatá'}</button><span role="status"></span></div>`;
    }
    if (entry.src) {
      return `<img class="saci-viewer-image" src="${escapeHtml(entry.src)}" alt="${escapeHtml(entry.name)}" />`;
    }
    if (typeof entry.content === 'string') {
      return `<pre class="saci-viewer-code">${escapeHtml(entry.content)}</pre>`;
    }

    return `
      <div class="saci-viewer-fallback">
        ${fileIconMarkup(entry, 72)}
        <p>Nenhum aplicativo do Tribo OS abre este formato ainda.</p>
        <span>${escapeHtml(entry.content || 'Conteúdo binário')}</span>
      </div>
    `;
  }

  setupEvents() {
    const edit=this.querySelector('[data-edit]');
    if(edit)this.listen(edit,'click',()=>{
      const body=this.querySelector('.saci-viewer-body');
      body.innerHTML='<div class="saci-editor"><textarea aria-label="Conteúdo do arquivo"></textarea><footer><span role="status"></span><button class="paje-btn paje-btn-ghost" data-cancel>Cancelar</button><button class="paje-btn paje-btn-primary" data-save>Salvar</button></footer></div>';
      const area=body.querySelector('textarea');area.value=this.entry.content;area.focus();
      body.querySelector('[data-cancel]').onclick=()=>{body.innerHTML=this.bodyMarkup(this.entry)};
      body.querySelector('[data-save]').onclick=async()=>{
        const b=body.querySelector('[data-save]');b.disabled=true;
        try{await workspaceFS.writeFile(this.entry.path,area.value,this.entry);this.entry={...this.entry,...await workspaceFS.stat(this.entry.path),content:area.value};body.innerHTML=this.bodyMarkup(this.entry);globalEventBus.emit('saci:refresh');}
        catch(e){body.querySelector('[role=status]').textContent=e.message;b.disabled=false;}
      };
    });
    const launch = this.querySelector('[data-player]');
    if (launch) this.listen(launch, 'click', async () => {
      const status = this.querySelector('[role=status]');
      launch.disabled = true;
      try {
        const blob = await (await fetch(this.entry.src,{credentials:new URL(this.entry.src,location.href).origin==='http://127.0.0.1:8000'?'include':'same-origin'})).blob();
        if (this.entry.playerPath) {
          const url = new URL(this.entry.playerPath, location.origin);
          url.searchParams.set('arquivo','1');
          const frame = document.createElement('iframe');
          frame.title = this.entry.mediaType === 'audio' ? 'Uirapuru' : 'Boitatá'; frame.style.cssText = 'width:100%;height:65vh;border:0';
          frame.addEventListener('load', () => frame.contentWindow.postMessage({
            type:'paje:arquivo', file:new File([blob], this.entry.name, {type:blob.type})
          }, location.origin), {once:true});
          this.querySelector('audio,video').pause();
          frame.src = url.href;
          this.querySelector('.saci-viewer-body').replaceChildren(frame);
          return;
        }
        status.textContent = 'Aplicativo indisponível. Confira a Loja Saci.';
      } catch { status.textContent = 'Falha ao abrir o aplicativo.'; }
      finally { launch.disabled = false; }
    });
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

if (!customElements.get('saci-viewer')) {
  customElements.define('saci-viewer', SaciViewer);
}
