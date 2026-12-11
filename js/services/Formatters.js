/**
 * Saci File Manager — Formatters
 * Funções de formatação localizadas (pt-BR) para tamanhos, datas e contagens.
 */

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

/**
 * Formata bytes em notação humana pt-BR (vírgula decimal).
 * @param {number} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
  if (bytes === null || bytes === undefined || Number.isNaN(bytes)) return '--';
  if (bytes === 0) return '0 B';

  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }

  const decimals = unit === 0 ? 0 : (value < 10 ? 1 : 0);
  return `${value.toFixed(decimals).replace('.', ',')} ${UNITS[unit]}`;
}

const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];

function pad(n) {
  return String(n).padStart(2, '0');
}

/**
 * Formata uma data ISO de forma relativa: "Hoje, 13:50", "Ontem, 18:15", "05 set, 14:00".
 * @param {string} iso
 * @returns {string}
 */
export function formatDate(iso) {
  if (!iso) return '--';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '--';

  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diffDays = Math.floor((startOfToday - new Date(date.getFullYear(), date.getMonth(), date.getDate())) / 86400000);
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;

  if (diffDays === 0) return `Hoje, ${time}`;
  if (diffDays === 1) return `Ontem, ${time}`;
  if (diffDays < 7) return `${diffDays} dias atrás`;
  if (date.getFullYear() === now.getFullYear()) return `${pad(date.getDate())} ${MONTHS[date.getMonth()]}, ${time}`;
  return `${pad(date.getDate())} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`;
}

/**
 * Data completa para o painel de detalhes.
 * @param {string} iso
 */
export function formatDateFull(iso) {
  if (!iso) return '--';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '--';
  return `${pad(date.getDate())} ${MONTHS[date.getMonth()]} ${date.getFullYear()} às ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * Pluraliza contagens: pluralize(1, 'item', 'itens') => "1 item".
 * @param {number} count
 * @param {string} singular
 * @param {string} plural
 */
export function pluralize(count, singular, plural) {
  return `${count} ${count === 1 ? singular : plural}`;
}

/**
 * Escapa texto para interpolação segura em templates HTML.
 * @param {string} value
 */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
