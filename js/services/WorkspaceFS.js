/**
 * Saci File Manager — WorkspaceFS
 *
 * Camada de acesso ao sistema de arquivos do sandbox pajeWorkspace.
 *
 * Toda a API é assíncrona de propósito: hoje os dados vivem no localStorage
 * (LocalStorageDriver), amanhã basta trocar o driver por HttpDriver apontando
 * para o backend FastAPI — nenhum componente da interface precisa mudar.
 */

import { PROJECT_MARKERS } from './ProjectTypes.js';

const FS_KEY = 'saci_fs';
const FS_VERSION_KEY = 'saci_fs_version';
const FS_VERSION = '3';
const TRASH_ROOT = '.Trash';

/** Capacidade fictícia do dispositivo enquanto não há backend real. */
const DEVICE_CAPACITY = 512 * 1024 * 1024 * 1024;
const DEVICE_BASE_USED = 186 * 1024 * 1024 * 1024;

const KB = 1024;
const MB = 1024 * KB;

/** Consulta rápida dos nomes que identificam o tipo de projeto de uma pasta. */
const MARKER_SET = new Set(PROJECT_MARKERS);

function hoursAgo(hours) {
  return new Date(Date.now() - hours * 3600000).toISOString();
}

function daysAgo(days) {
  return new Date(Date.now() - days * 86400000).toISOString();
}

/**
 * Estrutura inicial do pajeWorkspace. Arquivos com `src` apontam para assets
 * reais do repositório, o que dá miniaturas verdadeiras à interface.
 */
function buildSeed() {
  const dir = (name, children, extra = {}) => ({ type: 'dir', name, children, mtime: hoursAgo(3), ...extra });
  const file = (name, size, mtime, extra = {}) => ({ type: 'file', name, size, mtime, ...extra });

  return {
    '': dir('pajeWorkspace', ['Desktop', 'Documents', 'Downloads', 'Pictures', 'Music', 'Videos', 'Projects', '.config'], { mtime: hoursAgo(1) }),

    'Desktop': dir('Desktop', ['bem_vindo.txt', 'notas_rapidas.md'], { mtime: hoursAgo(2) }),
    'Desktop/bem_vindo.txt': file('bem_vindo.txt', 312, hoursAgo(2), {
      starred: true,
      content: 'Bem-vindo ao Tribo OS.\n\nO Saci é o gerenciador de arquivos do sistema.\n\nAtalhos úteis:\n  F4        terminal integrado\n  F2        renomear\n  F3        dividir a tela\n  Ctrl+F    buscar\n  Ctrl+L    editar o caminho\n  Ctrl+1/2/3  ícones, lista, detalhes'
    }),
    'Desktop/notas_rapidas.md': file('notas_rapidas.md', 684, hoursAgo(5), {
      content: '# Notas rápidas\n\n- [x] Fechar a paleta de ícones\n- [x] Gerar wallpapers padrão\n- [ ] Ligar o Saci ao backend FastAPI\n- [ ] Empacotar o instalador Calamares\n'
    }),

    'Documents': dir('Documents', ['arquitetura.md', 'relatorio.txt', 'config.json', 'design-system.md', 'orcamento.csv'], { mtime: hoursAgo(4) }),
    'Documents/arquitetura.md': file('arquitetura.md', 1.2 * KB, hoursAgo(6), {
      starred: true,
      content: '# Arquitetura do Tribo OS\n\nSistema construído sobre Web Components nativos, sem framework.\n\n## Camadas\n\n1. **paje-ui** — design system e componentes base\n2. **aplicações** — Saci, terminal, configurações\n3. **backend** — FastAPI expondo o sistema de arquivos real\n'
    }),
    'Documents/relatorio.txt': file('relatorio.txt', 450, daysAgo(1), {
      content: 'Relatório de progresso — Pajé Linux\n\nÍcones gerados: 429\nWallpapers: 5\nAplicações em desenvolvimento: 1 (Saci)\n'
    }),
    'Documents/config.json': file('config.json', 320, hoursAgo(9), {
      content: '{\n  "projeto": "Tribo OS",\n  "status": "ativo",\n  "versao": "1.0.0",\n  "tema": "dark",\n  "icones": "paje-icon-language"\n}'
    }),
    'Documents/design-system.md': file('design-system.md', 3.4 * KB, daysAgo(2), {
      content: '# Pajé Design System\n\nPaleta: #E67E22 (primária), #D4A017 (acento), #121212 (fundo).\n\nEspaçamento em múltiplos de 4px. Raio padrão de 8px.\nTipografia Inter para interface, JetBrains Mono para código.\n'
    }),
    'Documents/orcamento.csv': file('orcamento.csv', 890, daysAgo(3), {
      content: 'item,categoria,valor\nservidor comfyui,infra,1200\nlicencas,software,340\ndominio,infra,60\n'
    }),

    'Downloads': dir('Downloads', ['paje_icons.zip', 'paje-ui-v1.0.tar.gz', 'pajeos-alpha.iso', 'inter-font.woff2'], { mtime: hoursAgo(8) }),
    'Downloads/paje_icons.zip': file('paje_icons.zip', 4.8 * MB, hoursAgo(8), { content: '[Arquivo binário ZIP — 429 ícones do Pajé]' }),
    'Downloads/paje-ui-v1.0.tar.gz': file('paje-ui-v1.0.tar.gz', 12.4 * MB, hoursAgo(11), { content: '[Tarball do toolkit Pajé UI]' }),
    'Downloads/pajeos-alpha.iso': file('pajeos-alpha.iso', 2.1 * 1024 * MB, daysAgo(4), { content: '[Imagem ISO instalável do Tribo OS alpha]' }),
    'Downloads/inter-font.woff2': file('inter-font.woff2', 96 * KB, daysAgo(6), { content: '[Fonte web Inter]' }),

    'Pictures': dir('Pictures', ['paje_default.png', 'paje_dark_tribal.png', 'cyber_forest.png', 'shamanic_constellation.png', 'amazon_matrix.png', 'logo_paje.png', 'logo_paje.svg'], { mtime: hoursAgo(3) }),
    'Pictures/paje_default.png': file('paje_default.png', 1245344, hoursAgo(3), { src: '../../paje-branding/output/wallpapers/master/paje_default.png', dimensions: '1024 × 1024', starred: true }),
    'Pictures/paje_dark_tribal.png': file('paje_dark_tribal.png', 1501068, hoursAgo(3), { src: '../../paje-branding/output/wallpapers/master/paje_dark_tribal.png', dimensions: '1024 × 1024' }),
    'Pictures/cyber_forest.png': file('cyber_forest.png', 1639715, hoursAgo(4), { src: '../../paje-branding/output/wallpapers/master/cyber_forest.png', dimensions: '1024 × 1024' }),
    'Pictures/shamanic_constellation.png': file('shamanic_constellation.png', 1696936, hoursAgo(4), { src: '../../paje-branding/output/wallpapers/master/shamanic_constellation.png', dimensions: '1024 × 1024' }),
    'Pictures/amazon_matrix.png': file('amazon_matrix.png', 1672740, hoursAgo(5), { src: '../../paje-branding/output/wallpapers/master/amazon_matrix.png', dimensions: '1024 × 1024' }),
    'Pictures/logo_paje.png': file('logo_paje.png', 758942, daysAgo(1), { src: '../../marca/logo.png', dimensions: '1024 × 1024', starred: true }),
    'Pictures/logo_paje.svg': file('logo_paje.svg', 15 * KB, daysAgo(1), {
      content: '<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg"><circle cx="50" cy="50" r="40" fill="#E67E22"/><path d="M30 62 L50 26 L70 62 Z" fill="#121212"/></svg>'
    }),

    'Music': dir('Music', ['hino_paje.mp3', 'ambiente_floresta.flac'], { mtime: daysAgo(9) }),
    'Music/hino_paje.mp3': file('hino_paje.mp3', 3.6 * MB, daysAgo(9), { duration: '3:42', content: '[Áudio MP3 — Hino do Pajé]' }),
    'Music/ambiente_floresta.flac': file('ambiente_floresta.flac', 28.7 * MB, daysAgo(12), { duration: '12:08', content: '[Áudio FLAC — ambiente]' }),

    'Videos': dir('Videos', ['demo_desktop.mp4'], { mtime: daysAgo(6) }),
    'Videos/demo_desktop.mp4': file('demo_desktop.mp4', 48.2 * MB, daysAgo(6), { duration: '1:24', dimensions: '1920 × 1080', content: '[Vídeo MP4 1080p — demonstração do desktop]' }),

    'Projects': dir('Projects', ['paje-ui', 'saci', 'paje-branding'], { mtime: hoursAgo(1) }),
    'Projects/paje-ui': dir('paje-ui', ['.git', 'node_modules', 'package.json', 'index.html', 'paje.css', 'PajeElement.js'], { mtime: hoursAgo(7) }),
    'Projects/paje-ui/.git': dir('.git', [], { hidden: true, mtime: hoursAgo(7) }),
    'Projects/paje-ui/node_modules': dir('node_modules', [], { mtime: hoursAgo(30) }),
    'Projects/paje-ui/package.json': file('package.json', 620, hoursAgo(7), {
      content: '{\n  "name": "paje-ui",\n  "version": "1.0.0",\n  "scripts": {\n    "dev": "vite",\n    "build": "vite build"\n  }\n}'
    }),
    'Projects/paje-ui/index.html': file('index.html', 5.1 * KB, hoursAgo(7), { content: '<!DOCTYPE html>\n<html lang="pt-BR" data-theme="dark">\n  <!-- Vitrine do Pajé UI -->\n</html>' }),
    'Projects/paje-ui/paje.css': file('paje.css', 1.1 * KB, hoursAgo(7), { content: "@import url('tokens.css');\n@import url('reset.css');\n@import url('typography.css');" }),
    'Projects/paje-ui/PajeElement.js': file('PajeElement.js', 2.0 * KB, hoursAgo(7), { content: 'export class PajeElement extends HTMLElement {\n  connectedCallback() {\n    this.render();\n    this.setupEvents();\n  }\n}' }),
    'Projects/saci': dir('saci', ['.git', 'index.html', 'saci.js', 'WorkspaceFS.js'], { mtime: hoursAgo(1) }),
    'Projects/saci/.git': dir('.git', [], { hidden: true, mtime: hoursAgo(1) }),
    'Projects/saci/index.html': file('index.html', 1.5 * KB, hoursAgo(1), {
      content: '<!DOCTYPE html>\n<html lang="pt-BR" data-theme="dark">\n  <!-- Saci -->\n</html>'
    }),
    'Projects/saci/saci.js': file('saci.js', 8.6 * KB, hoursAgo(1), { starred: true, content: "export class SaciApp {\n  constructor() {\n    this.panes = new Map();\n  }\n}" }),
    'Projects/saci/WorkspaceFS.js': file('WorkspaceFS.js', 7.1 * KB, hoursAgo(1), { content: 'export class WorkspaceFS {\n  async list(path) { /* ... */ }\n}' }),
    'Projects/paje-branding': dir('paje-branding', ['.venv', 'requirements.txt', 'main.py', 'generate_icons.py', 'brand.json'], { mtime: daysAgo(1) }),
    'Projects/paje-branding/.venv': dir('.venv', [], { hidden: true, mtime: daysAgo(3) }),
    'Projects/paje-branding/requirements.txt': file('requirements.txt', 96, daysAgo(3), {
      content: 'requests>=2.31\npillow>=10.2\nrembg>=2.0\n'
    }),
    'Projects/paje-branding/main.py': file('main.py', 780, daysAgo(1), {
      content: '#!/usr/bin/env python3\n"""Ponto de entrada da fabrica de icones do Paje."""\n\nfrom generate_icons import run\n\nif __name__ == "__main__":\n    run()\n'
    }),
    'Projects/paje-branding/generate_icons.py': file('generate_icons.py', 4.3 * KB, daysAgo(1), { content: '#!/usr/bin/env python3\n"""Fábrica de ícones do Pajé via ComfyUI."""\n\nimport json\nfrom comfyui_client import ComfyUIClient\n' }),
    'Projects/paje-branding/brand.json': file('brand.json', 2.8 * KB, daysAgo(1), { content: '{\n  "name": "Pajé Linux",\n  "palette": {\n    "primary": "#E67E22"\n  }\n}' }),

    '.config': dir('.config', ['saci.conf'], { hidden: true, mtime: daysAgo(2) }),
    '.config/saci.conf': file('saci.conf', 210, daysAgo(2), {
      hidden: true,
      content: '[saci]\nview_mode = grid\nshow_hidden = false\nsort_by = name\n'
    }),

    [TRASH_ROOT]: dir('Lixeira', [], { hidden: true })
  };
}

/* ------------------------------------------------------------------ *
 * Utilitários de caminho
 * ------------------------------------------------------------------ */

export function normalizePath(path = '') {
  return String(path).replace(/^\/+|\/+$/g, '');
}

export function joinPath(parent, name) {
  const clean = normalizePath(parent);
  return clean ? `${clean}/${name}` : name;
}

export function parentOf(path) {
  const parts = normalizePath(path).split('/').filter(Boolean);
  parts.pop();
  return parts.join('/');
}

export function basenameOf(path) {
  const parts = normalizePath(path).split('/').filter(Boolean);
  return parts.pop() || 'Início';
}

/* ------------------------------------------------------------------ *
 * Driver local (localStorage) — substituível pelo HttpDriver
 * ------------------------------------------------------------------ */

export class LocalStorageDriver {
  constructor() {
    // this.ensureSeed();
    setTimeout(() => this.ensureSeed(), 0); 
  }

  ensureSeed() {
    const version = localStorage.getItem(FS_VERSION_KEY);
    if (version !== FS_VERSION || !localStorage.getItem(FS_KEY)) {
      localStorage.setItem(FS_KEY, JSON.stringify(buildSeed()));
      localStorage.setItem(FS_VERSION_KEY, FS_VERSION);
    }
  }

  read() {
    try {
      return JSON.parse(localStorage.getItem(FS_KEY)) || buildSeed();
    } catch {
      return buildSeed();
    }
  }

  write(fs) {
    localStorage.setItem(FS_KEY, JSON.stringify(fs));
  }

  reset() {
    localStorage.removeItem(FS_KEY);
    localStorage.removeItem(FS_VERSION_KEY);
    this.ensureSeed();
  }

  /** Todas as chaves da subárvore de `path`, incluindo ela mesma. */
  subtree(fs, path) {
    const clean = normalizePath(path);

    // A raiz é a string vazia: nenhum prefixo a comparar, e a lixeira vive
    // fora da árvore do workspace.
    if (clean === '') {
      return Object.keys(fs).filter(key => key !== TRASH_ROOT && !key.startsWith(`${TRASH_ROOT}/`));
    }

    const prefix = `${clean}/`;
    return Object.keys(fs).filter(key => key === clean || key.startsWith(prefix));
  }

  /** Soma recursiva dos bytes de uma pasta. */
  sizeOf(fs, path) {
    const node = fs[normalizePath(path)];
    if (!node) return 0;
    if (node.type === 'file') return node.size || 0;
    return this.subtree(fs, path)
      .map(key => fs[key])
      .filter(item => item && item.type === 'file')
      .reduce((total, item) => total + (item.size || 0), 0);
  }

  /** Converte um nó bruto na entrada consumida pela interface. */
  toEntry(fs, path) {
    const clean = normalizePath(path);
    const node = fs[clean];
    if (!node) return null;

    const isDir = node.type === 'dir';
    const children = node.children || [];

    return {
      name: node.name,
      path: clean,
      parent: parentOf(clean),
      type: node.type,
      size: isDir ? this.sizeOf(fs, clean) : (node.size || 0),
      childCount: isDir ? children.length : 0,
      // Arquivos-marco que revelam o tipo de projeto (ver ProjectTypes.js).
      markers: isDir ? children.filter(name => MARKER_SET.has(name)) : [],
      mtime: node.mtime || new Date().toISOString(),
      hidden: Boolean(node.hidden) || node.name.startsWith('.'),
      starred: Boolean(node.starred),
      content: node.content || '',
      src: node.src || null,
      dimensions: node.dimensions || null,
      duration: node.duration || null,
      permissions: isDir ? 'drwxr-xr-x' : '-rw-r--r--',
      owner: 'local'
    };
  }

  /** Gera um nome livre de conflito dentro da pasta. */
  uniqueName(fs, parentPath, name) {
    const parent = fs[normalizePath(parentPath)];
    if (!parent) return name;

    const taken = new Set(parent.children || []);
    if (!taken.has(name)) return name;

    const dot = name.lastIndexOf('.');
    const base = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';

    let counter = 1;
    let candidate = `${base} (cópia)${ext}`;
    while (taken.has(candidate)) {
      counter += 1;
      candidate = `${base} (cópia ${counter})${ext}`;
    }
    return candidate;
  }
}

/* ------------------------------------------------------------------ *
 * Driver HTTP — contrato aguardando o backend FastAPI
 * ------------------------------------------------------------------ */

/**
 * Espelha a superfície do LocalStorageDriver sobre uma API REST.
 * Basta instanciar `new WorkspaceFS(new HttpDriver('http://localhost:8000'))`
 * quando os endpoints correspondentes existirem em backend/main.py.
 */
export class HttpDriver {
  constructor(baseUrl = '/api/fs') {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  async request(endpoint, options = {}) {
    const response = await fetch(`${this.baseUrl}${endpoint}`, {
      headers: { 'Content-Type': 'application/json' },
      ...options
    });
    if (!response.ok) {
      throw new Error(`WorkspaceFS: ${response.status} em ${endpoint}`);
    }
    return response.json();
  }
}

/* ------------------------------------------------------------------ *
 * Fachada pública
 * ------------------------------------------------------------------ */

export class WorkspaceFS {
  constructor(driver = new LocalStorageDriver()) {
    this.driver = driver;
    this.rootLabel = 'Início';
    this.rootPath = '/Workspace';
    this.trashRoot = TRASH_ROOT;
  }

  /** Caminho absoluto exibido na barra de endereço e no terminal. */
  absolute(path = '') {
    const clean = normalizePath(path);
    return clean ? `${this.rootPath}/${clean}` : this.rootPath;
  }

  async exists(path) {
    const fs = this.driver.read();
    return Boolean(fs[normalizePath(path)]);
  }

  async stat(path) {
    const fs = this.driver.read();
    return this.driver.toEntry(fs, path);
  }

  /**
   * Lista o conteúdo de uma pasta já ordenado.
   * @param {string} path
   * @param {{sortBy?: string, sortOrder?: string, showHidden?: boolean, filter?: string}} [options]
   */
  async list(path = '', options = {}) {
    const { sortBy = 'name', sortOrder = 'asc', showHidden = false, filter = '' } = options;
    const fs = this.driver.read();
    const clean = normalizePath(path);
    const node = fs[clean];

    if (!node || node.type !== 'dir') return [];

    let entries = (node.children || [])
      .map(childName => this.driver.toEntry(fs, joinPath(clean, childName)))
      .filter(Boolean);

    if (!showHidden) {
      entries = entries.filter(entry => !entry.hidden);
    }

    if (filter) {
      const needle = filter.toLowerCase();
      entries = entries.filter(entry => entry.name.toLowerCase().includes(needle));
    }

    return sortEntries(entries, sortBy, sortOrder);
  }

  async read(path) {
    const entry = await this.stat(path);
    return entry ? entry.content : '';
  }

  async mkdir(parentPath, name) {
    const fs = this.driver.read();
    const parent = normalizePath(parentPath);

    if (!fs[parent] || fs[parent].type !== 'dir') {
      throw new Error('Pasta de destino inexistente.');
    }
    if (!isValidName(name)) {
      throw new Error('Nome inválido.');
    }
    if ((fs[parent].children || []).includes(name)) {
      throw new Error(`Já existe um item chamado "${name}".`);
    }

    fs[parent].children.push(name);
    fs[joinPath(parent, name)] = {
      type: 'dir',
      name,
      children: [],
      mtime: new Date().toISOString()
    };
    this.driver.write(fs);
    return this.driver.toEntry(fs, joinPath(parent, name));
  }

  async createFile(parentPath, name, content = '') {
    const fs = this.driver.read();
    const parent = normalizePath(parentPath);

    if (!fs[parent] || fs[parent].type !== 'dir') {
      throw new Error('Pasta de destino inexistente.');
    }
    if (!isValidName(name)) {
      throw new Error('Nome inválido.');
    }
    if ((fs[parent].children || []).includes(name)) {
      throw new Error(`Já existe um item chamado "${name}".`);
    }

    fs[parent].children.push(name);
    fs[joinPath(parent, name)] = {
      type: 'file',
      name,
      size: new Blob([content]).size,
      content,
      mtime: new Date().toISOString()
    };
    this.driver.write(fs);
    return this.driver.toEntry(fs, joinPath(parent, name));
  }

  async writeFile(path, content) {
    const fs = this.driver.read();
    const clean = normalizePath(path);
    const node = fs[clean];
    if (!node || node.type !== 'file') throw new Error('Arquivo inexistente.');

    node.content = content;
    node.size = new Blob([content]).size;
    node.mtime = new Date().toISOString();
    this.driver.write(fs);
    return this.driver.toEntry(fs, clean);
  }

  async rename(path, newName) {
    const fs = this.driver.read();
    const clean = normalizePath(path);
    const node = fs[clean];

    if (!node) throw new Error('Item inexistente.');
    if (!isValidName(newName)) throw new Error('Nome inválido.');
    if (node.name === newName) return this.driver.toEntry(fs, clean);

    const parent = parentOf(clean);
    if ((fs[parent]?.children || []).includes(newName)) {
      throw new Error(`Já existe um item chamado "${newName}".`);
    }

    const target = joinPath(parent, newName);
    this.relocate(fs, clean, target);
    fs[target].name = newName;
    fs[target].mtime = new Date().toISOString();

    const siblings = fs[parent]?.children || [];
    const index = siblings.indexOf(node.name);
    if (index !== -1) siblings[index] = newName;

    this.driver.write(fs);
    return this.driver.toEntry(fs, target);
  }

  async move(path, destDir) {
    const fs = this.driver.read();
    const clean = normalizePath(path);
    const dest = normalizePath(destDir);

    if (!fs[clean]) throw new Error('Item inexistente.');
    if (!fs[dest] || fs[dest].type !== 'dir') throw new Error('Destino inválido.');
    if (clean === dest || dest.startsWith(`${clean}/`)) {
      throw new Error('Não é possível mover uma pasta para dentro dela mesma.');
    }
    if (parentOf(clean) === dest) return this.driver.toEntry(fs, clean);

    const name = this.driver.uniqueName(fs, dest, fs[clean].name);
    const target = joinPath(dest, name);

    this.detachFromParent(fs, clean);
    this.relocate(fs, clean, target);
    fs[target].name = name;
    fs[dest].children.push(name);

    this.driver.write(fs);
    return this.driver.toEntry(fs, target);
  }

  async copy(path, destDir) {
    const fs = this.driver.read();
    const clean = normalizePath(path);
    const dest = normalizePath(destDir);

    if (!fs[clean]) throw new Error('Item inexistente.');
    if (!fs[dest] || fs[dest].type !== 'dir') throw new Error('Destino inválido.');
    if (dest === clean || dest.startsWith(`${clean}/`)) {
      throw new Error('Não é possível copiar uma pasta para dentro dela mesma.');
    }

    const name = this.driver.uniqueName(fs, dest, fs[clean].name);
    const target = joinPath(dest, name);

    this.driver.subtree(fs, clean).forEach(key => {
      const suffix = key.slice(clean.length);
      fs[`${target}${suffix}`] = JSON.parse(JSON.stringify(fs[key]));
    });

    fs[target].name = name;
    fs[target].mtime = new Date().toISOString();
    fs[dest].children.push(name);

    this.driver.write(fs);
    return this.driver.toEntry(fs, target);
  }

  /** Move para a lixeira preservando a origem para restauração. */
  async trash(path) {
    const fs = this.driver.read();
    const clean = normalizePath(path);
    if (!fs[clean]) throw new Error('Item inexistente.');
    if (clean === '' || clean === TRASH_ROOT) throw new Error('Item protegido.');
    if (clean.startsWith(`${TRASH_ROOT}/`)) return this.remove(path);

    const origin = parentOf(clean);
    const name = this.driver.uniqueName(fs, TRASH_ROOT, fs[clean].name);
    const target = joinPath(TRASH_ROOT, name);

    this.detachFromParent(fs, clean);
    this.relocate(fs, clean, target);
    fs[target].name = name;
    fs[target].trashedFrom = origin;
    fs[target].trashedAt = new Date().toISOString();
    fs[TRASH_ROOT].children.push(name);

    this.driver.write(fs);
    return true;
  }

  async restore(path) {
    const fs = this.driver.read();
    const clean = normalizePath(path);
    const node = fs[clean];
    if (!node) throw new Error('Item inexistente.');

    const origin = normalizePath(node.trashedFrom || '');
    if (!fs[origin] || fs[origin].type !== 'dir') throw new Error('Pasta de origem não existe mais.');

    const name = this.driver.uniqueName(fs, origin, node.name);
    const target = joinPath(origin, name);

    this.detachFromParent(fs, clean);
    this.relocate(fs, clean, target);
    fs[target].name = name;
    delete fs[target].trashedFrom;
    delete fs[target].trashedAt;
    fs[origin].children.push(name);

    this.driver.write(fs);
    return this.driver.toEntry(fs, target);
  }

  /** Exclusão definitiva. */
  async remove(path) {
    const fs = this.driver.read();
    const clean = normalizePath(path);
    if (!fs[clean] || clean === '') return false;

    this.detachFromParent(fs, clean);
    this.driver.subtree(fs, clean).forEach(key => delete fs[key]);
    this.driver.write(fs);
    return true;
  }

  async emptyTrash() {
    const fs = this.driver.read();
    const count = (fs[TRASH_ROOT].children || []).length;
    this.driver.subtree(fs, TRASH_ROOT)
      .filter(key => key !== TRASH_ROOT)
      .forEach(key => delete fs[key]);
    fs[TRASH_ROOT].children = [];
    this.driver.write(fs);
    return count;
  }

  async toggleStar(path) {
    const fs = this.driver.read();
    const node = fs[normalizePath(path)];
    if (!node) return false;
    node.starred = !node.starred;
    this.driver.write(fs);
    return node.starred;
  }

  /** Busca recursiva por nome a partir de uma raiz. */
  async search(query, root = '') {
    const fs = this.driver.read();
    const needle = String(query).trim().toLowerCase();
    if (!needle) return [];

    const base = normalizePath(root);
    return this.driver.subtree(fs, base)
      .filter(key => key !== base && !key.startsWith(TRASH_ROOT))
      .map(key => this.driver.toEntry(fs, key))
      .filter(entry => entry && entry.name.toLowerCase().includes(needle))
      .slice(0, 200);
  }

  /** Todos os itens marcados como favoritos. */
  async starred() {
    const fs = this.driver.read();
    return Object.keys(fs)
      .filter(key => key && fs[key].starred)
      .map(key => this.driver.toEntry(fs, key))
      .filter(Boolean);
  }

  /** Itens modificados nas últimas 48 horas. */
  async recent(limit = 20) {
    const fs = this.driver.read();
    const cutoff = Date.now() - 48 * 3600000;
    return Object.keys(fs)
      .filter(key => key && fs[key].type === 'file' && !key.startsWith(TRASH_ROOT))
      .map(key => this.driver.toEntry(fs, key))
      .filter(entry => entry && new Date(entry.mtime).getTime() >= cutoff)
      .sort((a, b) => new Date(b.mtime) - new Date(a.mtime))
      .slice(0, limit);
  }

  /** Estatísticas do dispositivo para a barra de armazenamento. */
  async usage() {
    const fs = this.driver.read();
    const workspace = this.driver.sizeOf(fs, '');
    const used = DEVICE_BASE_USED + workspace;
    return {
      total: DEVICE_CAPACITY,
      used,
      free: DEVICE_CAPACITY - used,
      workspace,
      percent: Math.round((used / DEVICE_CAPACITY) * 100)
    };
  }

  async trashCount() {
    const fs = this.driver.read();
    return (fs[TRASH_ROOT]?.children || []).length;
  }

  async reset() {
    this.driver.reset();
    return true;
  }

  /* --------------------------- internos --------------------------- */

  /** Reindexa a subárvore de `from` para `to`. */
  relocate(fs, from, to) {
    this.driver.subtree(fs, from).forEach(key => {
      const suffix = key.slice(from.length);
      fs[`${to}${suffix}`] = fs[key];
      delete fs[key];
    });
  }

  detachFromParent(fs, path) {
    const parent = parentOf(path);
    const name = basenameOf(path);
    if (fs[parent] && Array.isArray(fs[parent].children)) {
      fs[parent].children = fs[parent].children.filter(child => child !== name);
    }
  }
}

/* ------------------------------------------------------------------ *
 * Ordenação compartilhada (usada também pela busca e pelo terminal)
 * ------------------------------------------------------------------ */

export function sortEntries(entries, sortBy = 'name', sortOrder = 'asc') {
  const direction = sortOrder === 'desc' ? -1 : 1;
  const collator = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' });

  return [...entries].sort((a, b) => {
    // Pastas sempre antes de arquivos, independente do critério.
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;

    switch (sortBy) {
      case 'size':
        return (a.size - b.size) * direction;
      case 'modified':
        return (new Date(a.mtime) - new Date(b.mtime)) * direction;
      case 'type':
        return collator.compare(extensionKey(a.name), extensionKey(b.name)) * direction
          || collator.compare(a.name, b.name);
      default:
        return collator.compare(a.displayName || a.name, b.displayName || b.name) * direction;
    }
  });
}

function extensionKey(name = '') {
  const idx = name.lastIndexOf('.');
  return idx > 0 ? name.slice(idx + 1).toLowerCase() : '';
}

export function isValidName(name) {
  return typeof name === 'string'
    && name.trim().length > 0
    && name.length <= 255
    && !/[\/\\]/.test(name)
    && name !== '.'
    && name !== '..';
}

const api = new URL('/api/apps/service-workspace.files/', location.href);
api.port = ['8765','8766'].includes(location.port) ? '8765' : '8000';

export async function request(route, path = '', operation, signal) {
  if (['pastas', 'item', 'conteudo'].includes(route) && path !== TRASH_ROOT &&
      path.split('/').some(part => part.startsWith('.'))) {
    throw Error('Este caminho é reservado aos aplicativos.');
  }
  const url = new URL(route, api);
  if(path) url.searchParams.set('path', path);
  const options = {cache:'no-store',signal};
  if(operation){
    options.method='POST';
    options.headers={'Content-Type':'application/json'};
    options.body=JSON.stringify(operation);
  }
  const response=await fetch(url,{...options,credentials:'include'});
  if(!response.headers.get('content-type')?.includes('application/json')){
    throw Error('A API do Saci não retornou JSON (HTTP '+response.status+'). Confira se esta edição inclui o módulo de arquivos.');
  }
  let body;
  try {body=await response.json();} catch {throw Error('Resposta incompleta da API do Saci (HTTP '+response.status+').');}
  if(!response.ok) throw Object.assign(
    Error(typeof body.detail==='string'?body.detail:body.detail?.message||'Falha na operação (HTTP '+response.status+').',
          {cause:body.detail}),{status:response.status});
  return body;
}

// The shared and installed entry points use the registered Python domain.
class PajeWorkspace {
  rootLabel = 'Workspace';
  rootPath = '/';
  trashRoot = TRASH_ROOT;
  absolute(path = '') { return '/' + normalizePath(path); }
  volumes() {return request('volumes');}
  async usage() {
    const info = await request('home');
    return info;
  }
  async list(path = '', options = {}) {
    const items = await request('pastas',path);
    const query = (options.filter || '').toLocaleLowerCase();
    return sortEntries(items.filter(e=>(options.showHidden || !e.hidden) &&
      e.name.toLocaleLowerCase().includes(query)), options.sortBy, options.sortOrder);
  }
  stat(path) { return request('item',path); }
  async exists(path) { try { await this.stat(path); return true; } catch {return false;} }
  async search(query, path = '', options = {}) {
    const terms = String(query).trim();
    if (terms.toLowerCase().startsWith('tag:')) {
      const params = new URLSearchParams();
      const groups = { all_of: [], any_of: [], exclude: [] };
      for (const part of terms.slice(4).split(',').map(x => x.trim()).filter(Boolean)) {
        const key = part.startsWith('-') ? 'exclude' : part.startsWith('|') ? 'any_of' : 'all_of';
        groups[key].push(key === 'all_of' ? part : part.slice(1));
      }
      for (const [key, names] of Object.entries(groups)) {
        if (names.length) params.set(key, names.join(','));
      }
      const hasTag = (row, tag) => (row.tags || []).some(item => item.toLocaleLowerCase() === tag.toLocaleLowerCase());
      const matches = row => groups.all_of.every(tag => hasTag(row, tag))
        && (!groups.any_of.length || groups.any_of.some(tag => hasTag(row, tag)))
        && groups.exclude.every(tag => !hasTag(row, tag));

      if (!path.startsWith('@') && path !== '.Trash') {
        try {
          const rows = await request('etiquetas/buscar?' + params, path);
          if (rows.length || groups.any_of.length || groups.exclude.length) {
            return rows.filter(row => !path || row.path.startsWith(path + '/'));
          }
        } catch (error) {
          if (error.status !== 404) throw error;
        }
      }
      return (await this.list(path, options)).filter(matches);
    }
    return this.list(path, { ...options, filter: terms });
  }
  async searchIndex(query, path, options, filters, signal) {
    let terms = query;
    const advanced = { ...filters };
    if (!advanced.match && /^tag:/i.test(terms)) {
      advanced.tags = terms.slice(4);
      terms = '';
    }
    const route = path.startsWith('@remote/') ? 'remotos/search' : 'busca';
    const result = await request(route,'',{path,query:terms,hidden:options.showHidden,...advanced},signal);
    return {...result,items:sortEntries(result.items, options.sortBy, options.sortOrder)};
  }
  reindexHome(){return request('busca/reindexar','',{});}
  indexStatus(signal){return request('busca/indice','',undefined,signal);}
  collections(){return request('etiquetas/colecoes');}
  saveCollection(data){return request('etiquetas/colecoes','',data);}
  removeLabel(kind,name){return request('etiquetas/remover','',{kind,name});}
  catalogTags(){return request('etiquetas');}
  defineTag(data){return request('etiquetas/definir','',data);}
  async setTags(path,tags,paths=[path],mode='replace'){
    if(!path.startsWith('@')){
      try{return await request('etiquetas/aplicar','',{paths,tags,mode});}
      catch(error){if(error.status!==404||paths.length!==1||mode!=='replace')throw error;}
    }
    return request('tags','',{path,tags});
  }
  async recent() {return (await this.list()).sort((a,b)=>b.mtime.localeCompare(a.mtime)).slice(0,20);}
  async starred() {return [];}
  async trashCount() {return (await request('pastas','.Trash')).length;}
  preview(path){return request('conteudo',path);}
  async read(path){return (await this.preview(path)).content;}
  op(action,path,args={}){
    if(path.startsWith('@remote/')){
      const remoteAction=action==='trash'||action==='remove'?'delete':action;
      if(!['mkdir','create','rename','delete'].includes(remoteAction))throw Error('Use copiar e colar para transferências remotas.');
      return request('remotos/operation','',{action:remoteAction,path,confirm:true,...args});
    }
    return request('operacoes','',{action,path,...args});
  }
  writeFile(path,content,entry){return request('edit','',{path,content,expected_size:entry.size,expected_mtime:entry.mtime});}
  mkdir(path,name){return this.op('mkdir',path,{name});}
  createFile(path,name,content=''){return this.op('create',path,{name,content});}
  rename(path,name){return this.op('rename',path,{name});}
  openReport(data){return request('relatorios/abertura','',data);}
  organizeBook(path){return request('pacotes/leitura','',{path});}
  async packageImport(path,destination,result,explicit=false){
    if(!['Music','Videos','Books','Pictures','Models3D'].includes(destination) ||
      !explicit&&path.split('/').slice(0,-1).join('/')===destination)return result;
    const target=destination+'/'+path.split('/').pop();
    try{
      const pkg=await request('pacotes','',{path:target});
      if(pkg.model){
        const {generate}=await import('./ModelView.js');
        await generate(pkg.folder+'/'+pkg.file);
      }
    }catch(error){
      throw Error('Arquivo transferido. Organização ou capa pendente em '+destination+': '+error.message);
    }
    return result;
  }
  async copy(path,destination){
    if(!path.startsWith('@remote/')&&!destination.startsWith('@remote/'))return this.packageImport(path,destination,await this.op('copy',path,{destination}));
    const job=await request('remotos/transfer','',{source:path,destination});
    for(let i=0;i<310;i++){
      await new Promise(r=>setTimeout(r,2000));
      const status=await request('remotos/transfer/'+job.id);
      if(status.state==='done')return this.packageImport(path,destination,status);
      if(status.state==='failed')throw Error('Transferência não concluída; verifique o destino.');
    }
    throw Error('A transferência não foi concluída dentro do limite de espera.');
  }
  async move(path,destination){return this.packageImport(path,destination,await this.op('move',path,{destination}));}
  trash(path){return this.op('trash',path);}
  restore(path){return this.op('restore',path);}
  remove(path){return this.op('remove',path);}
  emptyTrash(){return this.op('empty','');}
}
for (const name of ['toggleStar','reset']) {
  PajeWorkspace.prototype[name] = async () => {throw Error('Esta operação ainda está indisponível nesta edição.');};
}
export const workspaceFS = new PajeWorkspace();
