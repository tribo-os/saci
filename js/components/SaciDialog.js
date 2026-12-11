/**
 * Saci File Manager — <saci-dialog>
 * Diálogos modais do Saci: entrada de texto (substitui o prompt nativo) e confirmação.
 */

import { PajeElement } from '../../../../paje-ui/js/core/PajeElement.js';
import { escapeHtml } from '../services/Formatters.js';

export class SaciDialog extends PajeElement {
  /**
   * Diálogo com campo de texto.
   * @param {{title?: string, label?: string, value?: string, placeholder?: string,
   *          confirmText?: string, cancelText?: string, icon?: string, selectBase?: boolean}} options
   * @returns {Promise<string|null>} Texto informado ou null se cancelado.
   */
  static prompt(options = {}) {
    return SaciDialog.mount({ ...options, mode: 'prompt' });
  }

  /**
   * Diálogo de confirmação.
   * @param {{title?: string, message?: string, confirmText?: string, cancelText?: string,
   *          icon?: string, danger?: boolean}} options
   * @returns {Promise<boolean>}
   */
  static confirm(options = {}) {
    return SaciDialog.mount({ ...options, mode: 'confirm' }).then(Boolean);
  }

  static volume(volume, format) {
    return SaciDialog.mount({mode:'volume',title:'Configurações do disco',icon:'disk',
      volume,format,confirmText:'Salvar',cancelText:'Cancelar'});
  }

  static about() {
    return SaciDialog.mount({mode:'about',title:'Sobre o Saci',icon:'info',confirmText:'Fechar'});
  }

  static mount(options) {
    return new Promise((resolve) => {
      document.querySelectorAll('saci-dialog').forEach(dialog => dialog.remove());

      const dialog = document.createElement('saci-dialog');
      dialog.options = options;
      dialog.resolve = (value) => {
        dialog.remove();
        resolve(value);
      };
      document.body.appendChild(dialog);
    });
  }

  constructor() {
    super();
    this.options = {};
    this.resolve = () => {};
  }

  render() {
    const {
      mode = 'confirm',
      title = 'Saci',
      message = '',
      label = '',
      value = '',
      placeholder = '',
      confirmText = 'Confirmar',
      cancelText = 'Cancelar',
      icon = 'info',
      danger = false
    } = this.options;

    this.className = 'saci-dialog-backdrop';

    const body = mode === 'volume' ? this.volumeBody() : mode === 'about' ? this.aboutBody() : mode === 'prompt'
      ? `
        ${label ? `<label class="paje-label" for="saci-dialog-input">${escapeHtml(label)}</label>` : ''}
        <input type="text" id="saci-dialog-input" class="paje-input saci-dialog-input"
               value="${escapeHtml(value)}" placeholder="${escapeHtml(placeholder)}" autocomplete="off" spellcheck="false" />
        <p class="saci-dialog-error" hidden></p>
      `
      : `<p class="saci-dialog-message">${escapeHtml(message)}</p>`;

    this.innerHTML = `
      <div class="saci-dialog ${mode === 'about' ? 'saci-dialog-wide' : ''}" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}">
        <header class="saci-dialog-header">
          <span class="saci-dialog-icon ${danger ? 'is-danger' : ''}">
            <paje-symbol name="${icon}" size="22"></paje-symbol>
          </span>
          <h4 class="saci-dialog-title">${escapeHtml(title)}</h4>
        </header>

        <div class="saci-dialog-body">${body}</div>

        <footer class="saci-dialog-footer">
          ${mode === 'about' ? '' : `<paje-button variant="ghost" size="sm" data-action="cancel">${escapeHtml(cancelText)}</paje-button>`}
          <paje-button variant="${danger ? 'danger' : 'primary'}" size="sm" data-action="confirm">${escapeHtml(confirmText)}</paje-button>
        </footer>
      </div>
    `;
  }

  volumeBody() {
    const {volume:v,format}=this.options;
    return `<div class="saci-volume-settings">
      <div class="saci-settings-summary"><paje-symbol name="disk" size="30"></paje-symbol><div><strong>${escapeHtml(v.label)}</strong><p>${escapeHtml(format)} · ${v.mount?'Montado':'Não montado'}</p></div></div>
      <dl class="saci-settings-details"><dt>Dispositivo</dt><dd>${escapeHtml(v.device)}</dd><dt>Acesso</dt><dd>Somente leitura</dd><dt>Ponto de montagem</dt><dd>${escapeHtml(v.mount || 'Não montado')}</dd></dl>
      <label class="paje-label" for="saci-volume-label">Nome de exibição</label>
      <input id="saci-volume-label" class="paje-input" maxlength="80" value="${escapeHtml(v.label)}" ${v.id?'':'disabled'}>
      <label class="saci-settings-check"><input id="saci-volume-auto" type="checkbox" ${v.automount?'checked':''} ${v.id?'':'disabled'}> Montar automaticamente</label>
      ${v.id?'':'<p class="saci-dialog-message">Este dispositivo não possui uma identificação persistente para salvar preferências.</p>'}
      <button type="button" class="saci-open-disks" data-open-disks><paje-symbol name="disk" size="18"></paje-symbol> Abrir particionador de disco <paje-symbol name="forward" size="16"></paje-symbol></button>
      <p class="saci-dialog-error" hidden></p>
    </div>`;
  }

  aboutBody() {
    const rows=[['Windows','FAT32, exFAT, NTFS','FAT32 validado em QEMU; demais a validar'],['macOS','APFS, HFS+','Leitores incluídos; a validar'],['Linux','EXT2/3/4, XFS, Btrfs','Drivers incluídos; a validar'],['FreeBSD / Solaris','UFS, ZFS','UFS incluído; ZFS reconhecido, importação ainda não integrada'],['Haiku / BeOS','BeFS','Leitor incluído; a validar'],['Mídias ópticas','ISO 9660, UDF','Suporte do sistema; a validar']];
    return `<div class="saci-about">
      <h3>Saci · Gerenciador de arquivos</h3><p>Área de trabalho Pajé · Tribo OS</p>
      <p>Organize seus arquivos no Workspace, explore pastas em colunas ou painéis divididos e visualize mídias sem sair do gestor.</p>
      <h4>Sistemas de arquivos</h4><p>A mídia atual inclui os recursos abaixo. A montagem pelo Saci é somente leitura nesta versão.</p>
      <table class="saci-about-table"><thead><tr><th>Plataforma</th><th>Formatos</th><th>Compatibilidade</th></tr></thead><tbody>${rows.map(r=>'<tr>'+r.map(c=>'<td>'+escapeHtml(c)+'</td>').join('')+'</tr>').join('')}</tbody></table>
      <h4>Dispositivos</h4><p>USB, HD, SSD, SD, MMC, microSD e leitores Memory Stick compatíveis com USB Mass Storage. Dispositivos proprietários e criptografados podem exigir integração específica.</p>
      <h4>Notas da versão</h4><p>Cartões de discos, seleção visual, preferências persistentes e confirmação de desmontagem. Formatação e particionamento ficarão no gestor de discos dedicado.</p>
    </div>`;
  }

  setupEvents() {
    const input = this.querySelector('#saci-dialog-input');
    this.listen(this.querySelector('[data-open-disks]'),'click',()=>{
      sessionStorage.setItem('paje.discos.selection',JSON.stringify({device:this.options.volume.device,stamp:Date.now()}));
      parent.postMessage({type:'paje:abrir-discos'},'http://127.0.0.1:8000');
      this.resolve(null);
    });

    if (input) {
      requestAnimationFrame(() => {
        input.focus();
        // Ao renomear, selecionar apenas o nome base mantém a extensão intacta.
        const dot = input.value.lastIndexOf('.');
        if (this.options.selectBase && dot > 0) {
          input.setSelectionRange(0, dot);
        } else {
          input.select();
        }
      });

      this.listen(input, 'keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          this.submit();
        }
      });
    }

    this.listen(this.querySelector('[data-action="confirm"]'), 'click', () => this.submit());
    this.listen(this.querySelector('[data-action="cancel"]'), 'click', () => this.cancel());

    this.listen(this, 'pointerdown', (event) => {
      if (event.target === this) this.cancel();
    });

    this.listen(document, 'keydown', (event) => {
      if (event.key === 'Escape' && this.isConnected) {
        event.preventDefault();
        event.stopPropagation();
        this.cancel();
      }
    }, { capture: true });
  }

  submit() {
    if (this.options.mode === 'volume') {
      if (!this.options.volume.id) { this.resolve(null); return; }
      const label=this.querySelector('#saci-volume-label').value.trim();
      if (!label) { this.showError('Informe um nome válido.'); return; }
      this.resolve({label,automount:this.querySelector('#saci-volume-auto').checked});
      return;
    }
    if (this.options.mode !== 'prompt') {
      this.resolve(true);
      return;
    }

    const input = this.querySelector('#saci-dialog-input');
    const text = (input?.value || '').trim();

    if (!text) {
      this.showError('Informe um nome válido.');
      return;
    }
    if (/[\/\\]/.test(text)) {
      this.showError('O nome não pode conter "/" nem "\\".');
      return;
    }

    this.resolve(text);
  }

  cancel() {
    this.resolve(['prompt','volume'].includes(this.options.mode) ? null : false);
  }

  showError(text) {
    const error = this.querySelector('.saci-dialog-error');
    if (!error) return;
    error.textContent = text;
    error.hidden = false;
    this.querySelector('#saci-dialog-input')?.focus();
  }
}

if (!customElements.get('saci-dialog')) {
  customElements.define('saci-dialog', SaciDialog);
}
