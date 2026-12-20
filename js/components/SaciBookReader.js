import { request } from '../services/WorkspaceFS.js';
import { artwork } from '../services/PreviewArt.js';

export function openBookReader(entry) {
  document.querySelector('.saci-book-reader')?.close();
  const dialog = document.createElement('dialog');
  dialog.className = 'saci-book-reader';
  dialog.setAttribute('aria-labelledby', 'saci-reader-title');
  dialog.innerHTML = `
    <header>
      <h2 id="saci-reader-title"></h2>
      <button type="button" class="saci-icon-btn" aria-label="Fechar leitor" title="Fechar leitor">
        <paje-symbol name="close" size="18" aria-hidden="true"></paje-symbol>
      </button>
    </header>
    <article tabindex="0" aria-label="Texto do livro"></article>
    <footer>
      <button type="button" class="saci-pill-btn" data-reader-previous disabled>Anterior</button>
      <span role="status"></span>
      <button type="button" class="saci-pill-btn" data-reader-next disabled>Próxima</button>
    </footer>
  `;
  const title = dialog.querySelector('h2');
  const content = dialog.querySelector('article');
  const status = dialog.querySelector('[role="status"]');
  const previous = dialog.querySelector('[data-reader-previous]');
  const next = dialog.querySelector('[data-reader-next]');
  const controller = new AbortController();
  const { signal } = controller;
  const returnFocus = document.activeElement;
  let section = 0;
  let total = 0;
  title.textContent = entry.name || 'EPUB';

  async function load(index) {
    previous.disabled = next.disabled = true;
    content.setAttribute('aria-busy', 'true');
    status.textContent = 'Carregando…';
    status.setAttribute('role', 'status');
    try {
      const chapter = await request('livros/epub?section=' + index, entry.path, undefined, signal);
      if (signal.aborted) return;
      section = index;
      total = chapter.total;
      title.textContent = chapter.title || title.textContent;
      const children = chapter.blocks.map(block => {
        const tag = ['h3', 'blockquote', 'pre'].includes(block.kind) ? block.kind : 'p';
        const node = document.createElement(tag);
        node.textContent = block.text;
        return node;
      });
      if (index === 0 && !children.length) {
        const cover = await artwork({ ...entry, name: entry.path.split('/').pop() }, false, signal).catch(() => '');
        if (cover && !signal.aborted) {
          const img = new Image();
          img.alt = 'Capa do livro';
          img.src = cover;
          children.push(img);
        }
      }
      if (signal.aborted) return;
      if (children.length) {
        content.replaceChildren(...children);
      } else {
        content.textContent = 'Esta seção não contém texto.';
      }
      content.scrollTop = 0;
      content.focus({ preventScroll: true });
      status.setAttribute('role', 'status');
      status.textContent = `Seção ${section + 1} de ${total}`;
    } catch (error) {
      if (!signal.aborted) {
        status.setAttribute('role', 'alert');
        status.textContent = error.message;
      }
    } finally {
      content.removeAttribute('aria-busy');
      previous.disabled = section <= 0;
      next.disabled = section + 1 >= total;
    }
  }

  previous.onclick = () => load(section - 1);
  next.onclick = () => load(section + 1);
  dialog.querySelector('header button').onclick = () => dialog.close();
  dialog.addEventListener('close', () => {
    controller.abort();
    dialog.remove();
    returnFocus?.focus();
  }, { once: true });
  document.body.append(dialog);
  dialog.showModal();
  load(0);
}
