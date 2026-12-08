// Pure display and unit formatting helpers (ES module).
// Zero DOM access and zero global state dependencies.

/**
 * @param {number | string | null | undefined} n
 * @returns {string}
 */
export function fmt(n) {
  return n == null ? '—' : fmtK(n);
}

/**
 * @param {number | null | undefined} n
 * @returns {string}
 */
export function sign(n) {
  return n == null ? '—' : (n > 0 ? '+' : '') + n;
}

/**
 * @param {number} n
 * @returns {'up' | 'down' | 'flat'}
 */
export function dirClass(n) {
  return n > 0 ? 'up' : n < 0 ? 'down' : 'flat';
}

/**
 * @param {string} primary
 * @param {string} secondary
 * @param {string} [primClass]
 * @param {string} [secClass]
 * @returns {string}
 */
export function cell(primary, secondary, primClass, secClass) {
  return `<div class="cell"><span class="p ${primClass || ''}">${primary}</span><span class="s ${secClass || ''}">${secondary}</span></div>`;
}

/**
 * @param {number | string | null | undefined} v
 * @param {number} [d]
 * @returns {string}
 */
export function fmtN(v, d) {
  if (v == null || Number.isNaN(Number(v))) return '—';
  return parseFloat(String(v)).toFixed(d === undefined ? 2 : d);
}

/**
 * @param {number | string | null | undefined} v
 * @returns {string}
 */
export function fmtK(v) {
  const num = parseFloat(String(v)) || 0;
  if (Math.abs(num) >= 100000) return (num / 100000).toFixed(2) + 'L';
  if (Math.abs(num) >= 1000) return (num / 1000).toFixed(1) + 'K';
  return Math.round(num).toString();
}

/**
 * @param {number | string | null | undefined} v
 * @returns {string}
 */
export function fmtI(v) {
  return (parseFloat(String(v)) || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/**
 * @param {number} v
 * @returns {'var(--green)' | 'var(--red)'}
 */
export function sClr(v) {
  return v >= 0 ? 'var(--green)' : 'var(--red)';
}

/**
 * @param {number} v
 * @returns {'var(--red)' | 'var(--green)'}
 */
export function ceOiChgClr(v) {
  return v >= 0 ? 'var(--red)' : 'var(--green)';
}

/** @type {Record<string, string>} */
const _HTML_ESCAPE_MAP = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/**
 * @param {unknown} value
 * @returns {string}
 */
export function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => _HTML_ESCAPE_MAP[ch] || ch);
}

/**
 * @param {number | string | null | undefined} value
 * @returns {string}
 */
export function fmtCrLK(value) {
  const v = Number(value);
  if (value == null || value === '' || !Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  const prefix = v < 0 ? '-' : '';
  if (a >= 1e7) return prefix + (a / 1e7).toFixed(2) + 'Cr';
  if (a >= 1e5) return prefix + (a / 1e5).toFixed(2) + 'L';
  if (a >= 1e3) return prefix + (a / 1e3).toFixed(1) + 'K';
  return prefix + a.toFixed(0);
}

/**
 * @param {number} v
 * @param {string} [neutralVar]
 * @returns {string}
 */
export function signColor(v, neutralVar) {
  if (v > 0) return 'var(--pos)';
  if (v < 0) return 'var(--neg)';
  return neutralVar || 'var(--text-primary)';
}

/**
 * @param {Array<number | string> | null | undefined} values
 * @returns {{ min: number, max: number }}
 */
export function robustPriceExtent(values) {
  const nums = (values || []).map(Number).filter(Number.isFinite);
  if (!nums.length) return { min: 0, max: 1 };
  if (nums.length < 20) {
    return { min: Math.min(...nums), max: Math.max(...nums) };
  }
  const sorted = nums.slice().sort((a, b) => a - b);
  /** @param {number} p */
  const q = (p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor((p / 100) * (sorted.length - 1))))];
  return { min: q(5), max: q(95) };
}
