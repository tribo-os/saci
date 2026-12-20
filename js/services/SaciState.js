/**
 * Saci File Manager — SaciState
 * Preferências de interface reativas e persistidas entre sessões.
 */

import { Store } from '../../../../paje-ui/js/core/Store.js';

const PREFS_KEY = 'saci_prefs';

/** Chaves gravadas no localStorage; o restante do estado é volátil. */
const PERSISTED = [
  'viewMode', 'sortBy', 'sortOrder', 'showHidden',
  'tileSize', 'previewOpen', 'sidebarOpen', 'theme', 'splitView',
  'collapsedSidebarSections', 'expandedSystemFolders'
];

const DEFAULTS = {
  /** 'grid' | 'list' | 'details' */
  viewMode: 'grid',
  /** 'name' | 'size' | 'modified' | 'type' */
  sortBy: 'name',
  /** 'asc' | 'desc' */
  sortOrder: 'asc',
  showHidden: false,
  /** Largura do bloco na visão de ícones, em pixels. */
  tileSize: 104,
  previewOpen: true,
  sidebarOpen: true,
  collapsedSidebarSections: [],
  expandedSystemFolders: [],
  splitView: false,
  terminalOpen: false,
  theme: 'dark',
  /** Área de transferência volátil: { mode: 'copy'|'cut', paths: string[] } */
  clipboard: null
};

function loadPrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    const merged = { ...DEFAULTS };
    PERSISTED.forEach(key => {
      if (saved[key] !== undefined) merged[key] = saved[key];
    });
    return merged;
  } catch {
    return { ...DEFAULTS };
  }
}

class SaciStateStore extends Store {
  constructor() {
    super(loadPrefs());
    this.subscribe(() => this.persist());
  }

  get(key) {
    return this.state[key];
  }

  set(key, value) {
    this.state[key] = value;
    return value;
  }

  toggle(key) {
    return this.set(key, !this.state[key]);
  }

  persist() {
    const payload = {};
    PERSISTED.forEach(key => { payload[key] = this.state[key]; });
    localStorage.setItem(PREFS_KEY, JSON.stringify(payload));
  }

  /** Inverte a direção quando o mesmo critério é reaplicado. */
  applySort(sortBy) {
    if (this.state.sortBy === sortBy) {
      this.set('sortOrder', this.state.sortOrder === 'asc' ? 'desc' : 'asc');
    } else {
      this.set('sortBy', sortBy);
      this.set('sortOrder', 'asc');
    }
  }

  /** Opções de listagem derivadas do estado atual. */
  listOptions(extra = {}) {
    return {
      sortBy: this.state.sortBy,
      sortOrder: this.state.sortOrder,
      showHidden: this.state.showHidden,
      ...extra
    };
  }
}

export const saciState = new SaciStateStore();
