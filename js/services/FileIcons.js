import {associatedIcon} from './Associations.js';
/**
 * Saci File Manager — FileIcons
 * Resolve o ícone Pajé, o rótulo de tipo e a cor de destaque de cada entrada do sistema de arquivos.
 * Todos os nomes retornados existem em paje-branding/output/icons.
 */

/** Pastas reconhecidas por nome (XDG user dirs + especiais do Pajé). */
const FOLDER_ICONS = {
  '': 'home',
  'home': 'home',
  'desktop': 'desktop',
  'documents': 'documents',
  'documentos': 'documents',
  'downloads': 'downloads',
  'pictures': 'pictures-folder',
  'imagens': 'pictures-folder',
  'music': 'music-folder',
  'músicas': 'music-folder',
  'videos': 'videos-folder',
  'vídeos': 'videos-folder',
  'books': 'books-folder',
  'livros': 'books-folder',
  'models3d': 'models3d-folder',
  'models-3d': 'models3d-folder',
  'projects': 'projects-folder',
  'projetos': 'projects-folder',
  'public': 'public-folder',
  'templates': 'templates-folder',
  'games': 'games-folder',
  'modelos': 'templates-folder',
  '.trash': 'trash',
  'lixeira': 'trash',
  '.config': 'mime-config',
  'cloud': 'cloud-folder',
  'network': 'network-folder'
};

/** Extensão -> { icon, kind, accent } */
const EXTENSION_MAP = {
  // Texto e documentos
  txt: ['mime-text', 'Documento de texto', 'text'],
  md: ['markdown-editor', 'Markdown', 'text'],
  rtf: ['mime-document', 'Rich Text', 'text'],
  pdf: ['mime-pdf', 'Documento PDF', 'document'],
  doc: ['word', 'Documento Word', 'document'],
  docx: ['word', 'Documento Word', 'document'],
  odt: ['mime-document', 'Documento ODF', 'document'],
  epub: ['mime-ebook', 'Livro EPUB', 'document'],
  mobi: ['mime-ebook', 'Livro Kindle', 'document'],

  // Planilhas e apresentações
  csv: ['mime-csv', 'Planilha CSV', 'sheet'],
  xls: ['excel', 'Planilha Excel', 'sheet'],
  xlsx: ['excel', 'Planilha Excel', 'sheet'],
  ods: ['mime-spreadsheet', 'Planilha ODF', 'sheet'],
  ppt: ['powerpoint', 'Apresentação', 'sheet'],
  pptx: ['powerpoint', 'Apresentação', 'sheet'],
  odp: ['mime-presentation', 'Apresentação ODF', 'sheet'],

  // Imagens
  'tif': ['mime-image', 'TIFF', 'image'],
  'jp2': ['mime-image', 'JPEG 2000', 'image'],
  'pgm': ['mime-image', 'PGM', 'image'],
  'ppm': ['mime-image', 'PPM', 'image'],
  'mjpg': ['mime-video', 'MJPEG', 'media'],
  'wmv': ['mime-video', 'WMV', 'media'],
  'mpg': ['mime-video', 'MPEG', 'media'],
  '3gp': ['mime-video', '3GP', 'media'],
  'au': ['mime-audio', 'AU', 'media'],
  'aif': ['mime-audio', 'AIFF', 'media'],
  'aac': ['mime-audio', 'AAC', 'media'],
  dds: ['mime-image', 'DDS', 'image'],
  avif: ['mime-image', 'AVIF', 'image'],
  dng: ['mime-image', 'DNG', 'image'],
  heic: ['mime-image', 'HEIC', 'image'],
  cr2: ['mime-image', 'CR2', 'image'],
  nef: ['mime-image', 'NEF', 'image'],
  tga: ['mime-image', 'TGA', 'image'],
  ora: ['mime-image', 'ORA', 'image'],
  mpc: ['mime-audio', 'MPC', 'media'],
  wv: ['mime-audio', 'WV', 'media'],
  ape: ['mime-audio', 'APE', 'media'],
  aifc: ['mime-audio', 'AIFC', 'media'],
  mka: ['mime-audio', 'MKA', 'media'],
  wma: ['mime-audio', 'WMA', 'media'],
  opus: ['mime-audio', 'OPUS', 'media'],
  caf: ['mime-audio', 'CAF', 'media'],
  amr: ['mime-audio', 'AMR', 'media'],
  ac3: ['mime-audio', 'AC3', 'media'],
  spx: ['mime-audio', 'SPX', 'media'],
  ogv: ['mime-video', 'OGV', 'media'],
  m4v: ['mime-video', 'M4V', 'media'],
  dv: ['mime-video', 'DV', 'media'],
  mxf: ['mime-video', 'MXF', 'media'],
  flv: ['mime-video', 'FLV', 'media'],
  vob: ['mime-video', 'VOB', 'media'],
  png: ['mime-image', 'Imagem PNG', 'image'],
  jpg: ['mime-image', 'Imagem JPEG', 'image'],
  jpeg: ['mime-image', 'Imagem JPEG', 'image'],
  gif: ['mime-image', 'Imagem GIF', 'image'],
  webp: ['mime-image', 'Imagem WebP', 'image'],
  bmp: ['mime-image', 'Imagem BMP', 'image'],
  ico: ['mime-image', 'Ícone', 'image'],
  svg: ['mime-vector', 'Vetor SVG', 'image'],
  ai: ['illustrator', 'Illustrator', 'image'],
  psd: ['photoshop', 'Photoshop', 'image'],
  xcf: ['gimp', 'GIMP', 'image'],
  kra: ['krita', 'Krita', 'image'],
  fig: ['figma', 'Figma', 'image'],

  // Áudio e vídeo
  mp3: ['mime-audio', 'Áudio MP3', 'media'],
  wav: ['mime-audio', 'Áudio WAV', 'media'],
  flac: ['mime-audio', 'Áudio FLAC', 'media'],
  ogg: ['mime-audio', 'Áudio OGG', 'media'],
  m4a: ['mime-audio', 'Áudio AAC', 'media'],
  mp4: ['mime-video', 'Vídeo MP4', 'media'],
  mkv: ['mime-video', 'Vídeo Matroska', 'media'],
  avi: ['mime-video', 'Vídeo AVI', 'media'],
  mov: ['mime-video', 'Vídeo QuickTime', 'media'],
  webm: ['mime-video', 'Vídeo WebM', 'media'],
  srt: ['closed-captions', 'Legenda', 'media'],

  // Compactados e pacotes
  zip: ['mime-archive', 'Arquivo ZIP', 'archive'],
  tar: ['mime-archive', 'Tarball', 'archive'],
  gz: ['mime-archive', 'Tarball GZIP', 'archive'],
  xz: ['mime-archive', 'Tarball XZ', 'archive'],
  bz2: ['mime-archive', 'Tarball BZIP2', 'archive'],
  '7z': ['mime-archive', 'Arquivo 7-Zip', 'archive'],
  rar: ['mime-archive', 'Arquivo RAR', 'archive'],
  deb: ['mime-deb-package', 'Pacote Debian', 'package'],
  rpm: ['mime-rpm-package', 'Pacote RPM', 'package'],
  appimage: ['mime-appimage', 'AppImage', 'package'],
  flatpak: ['mime-flatpak', 'Flatpak', 'package'],
  iso: ['mime-disk-image', 'Imagem de disco', 'package'],
  img: ['mime-disk-image', 'Imagem de disco', 'package'],
  torrent: ['mime-torrent', 'Torrent', 'package'],

  // Código
  js: ['javascript', 'JavaScript', 'code'],
  mjs: ['javascript', 'ES Module', 'code'],
  ts: ['mime-code', 'TypeScript', 'code'],
  py: ['python', 'Python', 'code'],
  rs: ['rust', 'Rust', 'code'],
  go: ['golang', 'Go', 'code'],
  c: ['mime-code', 'Código C', 'code'],
  h: ['mime-code', 'Cabeçalho C', 'code'],
  cpp: ['cplusplus', 'C++', 'code'],
  java: ['java', 'Java', 'code'],
  rb: ['ruby', 'Ruby', 'code'],
  php: ['php', 'PHP', 'code'],
  sh: ['terminal', 'Script Shell', 'code'],
  bash: ['terminal', 'Script Bash', 'code'],
  html: ['mime-code', 'Documento HTML', 'code'],
  css: ['mime-code', 'Folha de estilo', 'code'],
  sql: ['sql-client', 'Script SQL', 'code'],

  // Dados e configuração
  json: ['mime-json', 'Dados JSON', 'config'],
  xml: ['mime-xml', 'Documento XML', 'config'],
  yaml: ['mime-config', 'Configuração YAML', 'config'],
  yml: ['mime-config', 'Configuração YAML', 'config'],
  toml: ['mime-config', 'Configuração TOML', 'config'],
  ini: ['mime-config', 'Configuração INI', 'config'],
  conf: ['mime-config', 'Configuração', 'config'],
  env: ['mime-config', 'Variáveis de ambiente', 'config'],
  log: ['mime-log', 'Arquivo de log', 'config'],
  db: ['mime-database-file', 'Banco de dados', 'config'],
  sqlite: ['mime-database-file', 'Banco SQLite', 'config'],

  // Diversos
  ttf: ['mime-font', 'Fonte TrueType', 'font'],
  otf: ['mime-font', 'Fonte OpenType', 'font'],
  woff: ['mime-font', 'Fonte Web', 'font'],
  woff2: ['mime-font', 'Fonte Web', 'font'],
  gpg: ['mime-encrypted', 'Arquivo criptografado', 'secure'],
  asc: ['mime-encrypted', 'Chave PGP', 'secure'],
  gltf: ['mime-3d-model', 'Modelo glTF', 'image'],
  glb: ['mime-3d-model', 'Modelo glTF binário', 'image'],
  fbx: ['mime-3d-model', 'Modelo FBX', 'image'],
  stl: ['mime-3d-model', 'Modelo 3D', 'image'],
  obj: ['mime-3d-model', 'Modelo 3D', 'image'],
  blend: ['blender', 'Cena Blender', 'image'],
  desktop: ['mime-executable', 'Atalho de aplicativo', 'package']
};

/** Famílias de tipo -> cor de destaque (usada em chips, barras e emblemas). */
export const ACCENTS = {
  folder: 'var(--paje-color-primary)',
  text: '#9AA7B4',
  document: '#E74C3C',
  sheet: '#2ECC71',
  image: '#9B59B6',
  media: '#3498DB',
  archive: '#D4A017',
  package: '#E67E22',
  code: '#F1C40F',
  config: '#16A085',
  font: '#C39BD3',
  secure: '#5D6D7E',
  unknown: '#7F8C8D'
};

/**
 * Extrai a extensão em minúsculas (considera .tar.gz como gz).
 * @param {string} name
 */
export function extensionOf(name = '') {
  const clean = name.replace(/^\.+/, '');
  const idx = clean.lastIndexOf('.');
  if (idx <= 0) return '';
  return clean.slice(idx + 1).toLowerCase();
}

function mediaMapping(entry) {
  const extension = extensionOf(entry.name);
  if (extension === 'ts' && entry.src) return ['mime-video', 'MPEG Transport Stream', 'video'];
  return EXTENSION_MAP[extension];
}

/**
 * Nome do ícone Pajé para uma entrada.
 * @param {{name: string, type: string, path?: string, icon?: string}} entry
 */
export function iconForEntry(entry) {
  if (!entry) return 'mime-unknown';
  if (entry.icon) return entry.icon;

  if (entry.type === 'dir') {
    const key = (entry.name || '').toLowerCase();
    return FOLDER_ICONS[key] || 'files';
  }

  const mapped = mediaMapping(entry);
  return mapped ? mapped[0] : 'mime-unknown';
}

/**
 * Rótulo de tipo legível em pt-BR.
 * @param {{name: string, type: string}} entry
 */
export function kindOf(entry) {
  if (!entry) return 'Desconhecido';
  if (entry.type === 'dir') return 'Pasta';

  const mapped = mediaMapping(entry);
  if (mapped) return mapped[1];

  const ext = extensionOf(entry.name);
  return ext ? `Arquivo ${ext.toUpperCase()}` : 'Arquivo';
}

/**
 * Família de tipo ('image', 'code', ...) usada para colorir e decidir pré-visualizações.
 * @param {{name: string, type: string}} entry
 */
export function familyOf(entry) {
  if (!entry) return 'unknown';
  if (entry.type === 'dir') return 'folder';
  const mapped = mediaMapping(entry);
  return mapped ? mapped[2] : 'unknown';
}

/**
 * Cor de destaque associada à entrada.
 * @param {{name: string, type: string}} entry
 */
export function accentOf(entry) {
  return ACCENTS[familyOf(entry)] || ACCENTS.unknown;
}

/** Família -> símbolo vetorial do <paje-symbol>, usado onde o ícone é pequeno. */
const FAMILY_SYMBOLS = {
  folder: 'folder',
  text: 'file',
  document: 'document',
  sheet: 'sheet',
  image: 'image',
  archive: 'archive',
  package: 'package',
  code: 'code',
  config: 'config',
  font: 'font',
  secure: 'secure',
  unknown: 'file'
};

/**
 * Símbolo vetorial equivalente ao tipo da entrada.
 * Em 16-24px o traço do <paje-symbol> lê melhor que a ilustração do Pajé.
 * @param {{name: string, type: string}} entry
 */
export function symbolOf(entry) {
  const family = familyOf(entry);
  if (family === 'media') {
    return iconForEntry(entry) === 'mime-audio' ? 'music' : 'video';
  }
  return FAMILY_SYMBOLS[family] || 'file';
}

/**
 * Indica se a entrada pode ser pré-visualizada como texto.
 * @param {{name: string, type: string}} entry
 */
export function isTextLike(entry) {
  return ['text', 'code', 'config', 'sheet'].includes(familyOf(entry));
}

/**
 * Indica se a entrada pode gerar miniatura de imagem.
 * @param {{name: string, type: string}} entry
 */
export function isImageLike(entry) {
  return familyOf(entry) === 'image';
}


// Biblioteca fixa do sistema, servida pelo próprio Pajé. Nenhum CDN.
const ICON_ROOT='http://127.0.0.1:8000/app/paje/icons/system';
const PLACE_NAMES=new Set(Object.values(FOLDER_ICONS).filter(x=>x!=='mime-config').concat(['files']));
const MIME_NAMES=new Set(Object.values(EXTENSION_MAP).map(x=>x[0]).concat(['mime-unknown']));
export function fileIconMarkup(entry,size=24){
  const custom=entry?.type==='file'&&associatedIcon(extensionOf(entry.name));
  const name=custom||iconForEntry(entry);
  const category=entry?.type==='dir'?'places':'mimetypes';
  const candidate=category==='places'?(PLACE_NAMES.has(name)?name:'files'):(custom||MIME_NAMES.has(name)?name:'mime-unknown');
  const n=Math.min(256,Math.max(12,Number(size)||24));
  return `<img class="saci-system-icon" src="${ICON_ROOT}/${category}/${candidate}.svg" alt="" width="${n}" height="${n}" loading="lazy" decoding="async" style="width:${n}px;height:${n}px;object-fit:contain;flex:none">`;
}
