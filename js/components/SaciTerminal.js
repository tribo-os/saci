/**
 * Saci File Manager — <saci-terminal>
 * Terminal integrado (F4) operando sobre o mesmo WorkspaceFS da interface gráfica.
 */

import { PajeElement } from '../../../../paje-ui/js/core/PajeElement.js';
import { globalEventBus } from '../../../../paje-ui/js/core/EventBus.js';
import { saciState } from '../services/SaciState.js';
import { workspaceFS, normalizePath, joinPath, parentOf } from '../services/WorkspaceFS.js';
import { formatBytes, formatDate, escapeHtml } from '../services/Formatters.js';

const COMMANDS = {
  help: 'lista os comandos disponíveis',
  ls: 'lista o conteúdo da pasta (use -l para detalhes)',
  cd: 'entra em uma pasta (cd .., cd ~)',
  pwd: 'mostra o caminho absoluto',
  tree: 'exibe a árvore de pastas',
  mkdir: 'cria uma pasta',
  touch: 'cria um arquivo de texto vazio',
  cat: 'mostra o conteúdo de um arquivo',
  rm: 'move um item para a lixeira (--force exclui)',
  mv: 'move um item para outra pasta',
  cp: 'copia um item para outra pasta',
  star: 'alterna o favorito de um item',
  find: 'busca itens por nome',
  du: 'mostra o tamanho de um item',
  df: 'mostra o uso do dispositivo',
  open: 'abre a pasta atual na interface gráfica',
  clear: 'limpa a tela',
  exit: 'fecha o terminal'
};

export class SaciTerminal extends PajeElement {
  constructor() {
    super();
    this.currentPath = '';
    this.history = [];
    this.historyIndex = -1;
  }

  render() {
    this.innerHTML = `
      <div class="saci-term">
        <header class="saci-term-head">
          <span class="saci-term-dot"></span>
          <span class="saci-term-title">Saci Shell — <span id="term-head-path">~</span></span>
          <div class="saci-term-head-actions">
            <button type="button" class="saci-term-btn" id="btn-term-clear" title="Limpar (Ctrl+L)">limpar</button>
            <button type="button" class="saci-term-btn" id="btn-term-close" title="Fechar (F4)">✕</button>
          </div>
        </header>

        <div class="saci-term-output" id="term-output">
          <div class="saci-term-banner">
            <strong>SACI SHELL</strong> <span>v1.1</span>
            <span>·</span> <span>arquivos pessoais</span>
            <span>·</span> <span>digite <b>help</b> para começar</span>
          </div>
        </div>

        <form class="saci-term-input-row" id="term-form">
          <span class="saci-term-prompt"><b>saci</b>@paje:<i id="term-prompt-path">~</i>$</span>
          <input type="text" id="term-input" autocomplete="off" spellcheck="false"
                 aria-label="Comando do terminal" placeholder="ls, cd, mkdir, find…" />
        </form>
      </div>
    `;
  }

  /* --------------------------- apresentação --------------------------- */

  print(html, className = '') {
    const output = this.querySelector('#term-output');
    if (!output) return;
    const line = document.createElement('div');
    line.className = `saci-term-line ${className}`;
    line.innerHTML = html;
    output.appendChild(line);
    output.scrollTop = output.scrollHeight;
  }

  printError(text) {
    this.print(escapeHtml(text), 'is-error');
  }

  shortPath(path = this.currentPath) {
    const clean = normalizePath(path);
    return clean ? `~/${clean}` : '~';
  }

  syncPrompt() {
    const label = this.shortPath();
    const prompt = this.querySelector('#term-prompt-path');
    const head = this.querySelector('#term-head-path');
    if (prompt) prompt.textContent = label;
    if (head) head.textContent = label;
  }

  /* ----------------------------- execução ----------------------------- */

  async execute(line) {
    this.print(
      `<span class="saci-term-echo"><b>saci</b>@paje:<i>${escapeHtml(this.shortPath())}</i>$</span> ${escapeHtml(line)}`,
      'is-echo'
    );

    const [command, ...args] = line.split(/\s+/).filter(Boolean);
    const flags = args.filter(arg => arg.startsWith('-'));
    const operands = args.filter(arg => !arg.startsWith('-'));

    try {
      await this.dispatch(command.toLowerCase(), operands, flags);
    } catch (error) {
      this.printError(error.message || String(error));
    }
  }

  async dispatch(command, args, flags) {
    switch (command) {
      case 'help': return this.cmdHelp();
      case 'ls':
      case 'll': return this.cmdLs(args, command === 'll' ? [...flags, '-l'] : flags);
      case 'cd': return this.cmdCd(args[0]);
      case 'pwd': return this.print(escapeHtml(workspaceFS.absolute(this.currentPath)));
      case 'tree': return this.cmdTree(args[0] || '');
      case 'mkdir': return this.cmdMkdir(args);
      case 'touch': return this.cmdTouch(args);
      case 'cat': return this.cmdCat(args[0]);
      case 'rm': return this.cmdRm(args, flags);
      case 'mv': return this.cmdMv(args);
      case 'cp': return this.cmdCp(args);
      case 'star': return this.cmdStar(args[0]);
      case 'find': return this.cmdFind(args.join(' '));
      case 'du': return this.cmdDu(args[0] || '');
      case 'df': return this.cmdDf();
      case 'open': return this.cmdOpen();
      case 'clear': return this.clearScreen();
      case 'exit': return saciState.set('terminalOpen', false);
      default:
        this.printError(`comando não encontrado: ${command}. Digite "help".`);
    }
  }

  cmdHelp() {
    const rows = Object.entries(COMMANDS)
      .map(([name, description]) => `  <b>${name.padEnd(7, ' ')}</b> <span class="saci-term-dim">${escapeHtml(description)}</span>`)
      .join('<br>');
    this.print(`Comandos disponíveis:<br>${rows}`);
  }

  async cmdLs(args, flags) {
    const target = this.resolve(args[0] || '');
    const entries = await workspaceFS.list(target, {
      showHidden: flags.includes('-a'),
      sortBy: 'name'
    });

    if (!entries.length) {
      this.print('<span class="saci-term-dim">(pasta vazia)</span>');
      return;
    }

    if (flags.includes('-l')) {
      const rows = entries.map(entry => {
        const size = entry.type === 'dir' ? `${entry.childCount} itens` : formatBytes(entry.size);
        return `<span class="saci-term-dim">${entry.permissions}</span>  ${size.padStart(10, ' ')}  ` +
          `<span class="saci-term-dim">${formatDate(entry.mtime).padEnd(16, ' ')}</span>  ` +
          `<span class="${entry.type === 'dir' ? 'saci-term-dir' : ''}">${escapeHtml(entry.name)}</span>`;
      });
      this.print(rows.join('<br>'));
      return;
    }

    this.print(entries.map(entry =>
      `<span class="${entry.type === 'dir' ? 'saci-term-dir' : ''}">${escapeHtml(entry.name)}${entry.type === 'dir' ? '/' : ''}</span>`
    ).join('&nbsp;&nbsp;'));
  }

  async cmdCd(target) {
    if (!target || target === '~') return this.navigate('');
    if (target === '..') return this.navigate(parentOf(this.currentPath));
    if (target === '.') return;

    const destination = this.resolve(target);
    const entry = await workspaceFS.stat(destination);

    if (!entry) throw new Error(`pasta não encontrada: ${target}`);
    if (entry.type !== 'dir') throw new Error(`não é uma pasta: ${target}`);
    this.navigate(destination);
  }

  async cmdTree(target, prefix = '', depth = 0) {
    const base = this.resolve(target);
    if (depth === 0) this.print(`<span class="saci-term-dir">${escapeHtml(this.shortPath(base))}</span>`);
    if (depth > 3) return;

    const entries = await workspaceFS.list(base, { showHidden: false });
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      const isLast = index === entries.length - 1;
      const branch = isLast ? '└── ' : '├── ';
      const name = entry.type === 'dir'
        ? `<span class="saci-term-dir">${escapeHtml(entry.name)}/</span>`
        : escapeHtml(entry.name);

      this.print(`<span class="saci-term-dim">${prefix}${branch}</span>${name}`);
      if (entry.type === 'dir') {
        await this.cmdTree(entry.path, `${prefix}${isLast ? '    ' : '│   '}`, depth + 1);
      }
    }
  }

  async cmdMkdir(args) {
    if (!args.length) throw new Error('uso: mkdir <nome>');
    for (const name of args) {
      await workspaceFS.mkdir(this.currentPath, name);
      this.print(`pasta criada: <span class="saci-term-dir">${escapeHtml(name)}/</span>`, 'is-success');
    }
    globalEventBus.emit('saci:fs-changed');
  }

  async cmdTouch(args) {
    if (!args.length) throw new Error('uso: touch <arquivo>');
    for (const name of args) {
      await workspaceFS.createFile(this.currentPath, name, '');
      this.print(`arquivo criado: ${escapeHtml(name)}`, 'is-success');
    }
    globalEventBus.emit('saci:fs-changed');
  }

  async cmdCat(target) {
    if (!target) throw new Error('uso: cat <arquivo>');
    const entry = await workspaceFS.stat(this.resolve(target));
    if (!entry) throw new Error(`arquivo não encontrado: ${target}`);
    if (entry.type === 'dir') throw new Error(`${target} é uma pasta`);
    this.print(`<pre class="saci-term-pre">${escapeHtml(entry.content || '(vazio)')}</pre>`);
  }

  async cmdRm(args, flags) {
    if (!args.length) throw new Error('uso: rm <item> [--force]');
    const permanent = flags.includes('--force') || flags.includes('-f');

    for (const target of args) {
      const path = this.resolve(target);
      const entry = await workspaceFS.stat(path);
      if (!entry) throw new Error(`item não encontrado: ${target}`);

      if (permanent) {
        await workspaceFS.remove(path);
        this.print(`excluído definitivamente: ${escapeHtml(target)}`, 'is-warning');
      } else {
        await workspaceFS.trash(path);
        this.print(`movido para a lixeira: ${escapeHtml(target)}`, 'is-success');
      }
    }
    globalEventBus.emit('saci:fs-changed');
  }

  async cmdMv(args) {
    if (args.length < 2) throw new Error('uso: mv <item> <pasta-destino>');
    await workspaceFS.move(this.resolve(args[0]), this.resolve(args[1]));
    this.print(`movido: ${escapeHtml(args[0])} → ${escapeHtml(args[1])}`, 'is-success');
    globalEventBus.emit('saci:fs-changed');
  }

  async cmdCp(args) {
    if (args.length < 2) throw new Error('uso: cp <item> <pasta-destino>');
    await workspaceFS.copy(this.resolve(args[0]), this.resolve(args[1]));
    this.print(`copiado: ${escapeHtml(args[0])} → ${escapeHtml(args[1])}`, 'is-success');
    globalEventBus.emit('saci:fs-changed');
  }

  async cmdStar(target) {
    if (!target) throw new Error('uso: star <item>');
    const starred = await workspaceFS.toggleStar(this.resolve(target));
    this.print(starred ? `★ favoritado: ${escapeHtml(target)}` : `☆ removido dos favoritos: ${escapeHtml(target)}`, 'is-success');
    globalEventBus.emit('saci:fs-changed');
  }

  async cmdFind(query) {
    if (!query) throw new Error('uso: find <termo>');
    const results = await workspaceFS.search(query, '');

    if (!results.length) {
      this.print('<span class="saci-term-dim">nenhum resultado</span>');
      return;
    }
    this.print(results.map(entry =>
      `<span class="${entry.type === 'dir' ? 'saci-term-dir' : ''}">~/${escapeHtml(entry.path)}</span>`
    ).join('<br>'));
  }

  async cmdDu(target) {
    const entry = await workspaceFS.stat(this.resolve(target));
    if (!entry) throw new Error(`item não encontrado: ${target}`);
    this.print(`${formatBytes(entry.size).padStart(10, ' ')}  ${escapeHtml(this.shortPath(entry.path))}`);
  }

  async cmdDf() {
    const usage = await workspaceFS.usage();
    const width = 28;
    const filled = Math.round((usage.percent / 100) * width);
    const bar = `${'█'.repeat(filled)}${'░'.repeat(width - filled)}`;

    this.print([
      `dispositivo  <b>Início</b>`,
      `uso          [${bar}] ${usage.percent}%`,
      `ocupado      ${formatBytes(usage.used)} de ${formatBytes(usage.total)}`,
      `workspace    ${formatBytes(usage.workspace)}`
    ].join('<br>'));
  }

  cmdOpen() {
    globalEventBus.emit('saci:navigate', this.currentPath);
    this.print('pasta aberta na interface gráfica', 'is-success');
  }

  clearScreen() {
    const output = this.querySelector('#term-output');
    if (output) output.innerHTML = '';
  }

  navigate(path) {
    globalEventBus.emit('saci:navigate', path);
  }

  /** Resolve um argumento relativo ao diretório atual do terminal. */
  resolve(target = '') {
    const value = String(target).trim();
    if (!value || value === '.') return this.currentPath;
    if (value === '~' || value === '/') return '';
    if (value === '..') return parentOf(this.currentPath);
    if (value.startsWith('/')) return normalizePath(value.slice(1));
    if (value.startsWith('~/')) return normalizePath(value.slice(2));
    return joinPath(this.currentPath, normalizePath(value));
  }

  /** Completa o nome do item pelo prefixo já digitado. */
  async complete(input) {
    const parts = input.value.split(/\s+/);
    const fragment = parts[parts.length - 1] || '';
    const entries = await workspaceFS.list(this.currentPath, { showHidden: true });
    const matches = entries.filter(entry => entry.name.startsWith(fragment));

    if (!matches.length) return;

    if (matches.length === 1) {
      parts[parts.length - 1] = matches[0].name + (matches[0].type === 'dir' ? '/' : '');
      input.value = parts.join(' ');
      return;
    }
    this.print(matches.map(entry => escapeHtml(entry.name)).join('&nbsp;&nbsp;'), 'is-dim');
  }

  setupEvents() {
    const input = this.querySelector('#term-input');
    const form = this.querySelector('#term-form');

    this.listen(form, 'submit', async (event) => {
      event.preventDefault();
      const line = input.value.trim();
      input.value = '';
      if (!line) return;

      this.history.push(line);
      this.historyIndex = this.history.length;
      await this.execute(line);
    });

    this.listen(input, 'keydown', async (event) => {
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        if (!this.history.length) return;
        this.historyIndex = Math.max(0, this.historyIndex - 1);
        input.value = this.history[this.historyIndex] || '';
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        this.historyIndex = Math.min(this.history.length, this.historyIndex + 1);
        input.value = this.history[this.historyIndex] || '';
      } else if (event.key === 'Tab') {
        event.preventDefault();
        await this.complete(input);
      } else if (event.key === 'l' && event.ctrlKey) {
        event.preventDefault();
        this.clearScreen();
      }
    });

    this.listen(this.querySelector('#btn-term-clear'), 'click', () => this.clearScreen());
    this.listen(this.querySelector('#btn-term-close'), 'click', () => saciState.set('terminalOpen', false));
    this.listen(this.querySelector('.saci-term-output'), 'click', () => input.focus());

    globalEventBus.on('saci:location-changed', ({ path }) => {
      this.currentPath = String(path).startsWith('saci:') ? '' : path;
      this.syncPrompt();
    });

    globalEventBus.on('saci:terminal-focus', () => input.focus());

    this.syncPrompt();
  }
}

if (!customElements.get('saci-terminal')) {
  customElements.define('saci-terminal', SaciTerminal);
}
