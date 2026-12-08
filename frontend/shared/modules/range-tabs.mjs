// Shared ATM range tabs, persistence keys, and HTML builders (ES module).

/** @typedef {{ value: number, label: string }} RangeTabOption */

/** @type {readonly RangeTabOption[]} */
export const RANGE_TAB_OPTIONS = Object.freeze([
  { value: 3, label: '\u00B13' },
  { value: 5, label: '\u00B15' },
  { value: 10, label: '\u00B110' },
  { value: 15, label: '\u00B115' },
  { value: 9999, label: 'All' },
]);

export const CHAIN_RANGE_STORAGE_KEY = 'mterminals.chainRange.v1';
export const CHAIN_RANGE_FALLBACK = 5;
export const SUMMARY_RANGE_STORAGE_KEY = 'mterminals.summaryRange.v1';
export const SUMMARY_RANGE_FALLBACK = 5;

/**
 * @param {string} storageKey
 * @param {number} fallbackValue
 * @returns {number}
 */
function _readSavedRange(storageKey, fallbackValue) {
  try {
    if (typeof localStorage === 'undefined') return fallbackValue;
    const saved = Number(localStorage.getItem(storageKey));
    return RANGE_TAB_OPTIONS.some((option) => option.value === saved)
      ? saved
      : fallbackValue;
  } catch (_) {
    return fallbackValue;
  }
}

/** @returns {number} */
export function getSavedChainRange() {
  return _readSavedRange(CHAIN_RANGE_STORAGE_KEY, CHAIN_RANGE_FALLBACK);
}

/** @returns {number} */
export function getSavedSummaryRange() {
  return _readSavedRange(SUMMARY_RANGE_STORAGE_KEY, SUMMARY_RANGE_FALLBACK);
}

export const RANGE_TAB_DEFAULT = getSavedChainRange();
export const SUMMARY_RANGE_DEFAULT = getSavedSummaryRange();

/**
 * @param {readonly RangeTabOption[]} [options]
 * @param {number | null} [defaultValue]
 * @returns {string}
 */
export function buildRangeTabsHtml(options, defaultValue) {
  const opts = options || RANGE_TAB_OPTIONS;
  const def = defaultValue != null ? defaultValue : RANGE_TAB_DEFAULT;
  return opts
    .map((opt) => {
      const active = opt.value === def ? ' active-range' : '';
      return `<button type="button" class="tab-btn${active}" onclick="switchChainRange(${opt.value},this)">${opt.label}</button>`;
    })
    .join('');
}

/**
 * @param {number | string | null | undefined} selectedValue
 * @param {readonly RangeTabOption[]} [options]
 * @returns {string}
 */
export function buildRangeSelectOptionsHtml(selectedValue, options) {
  const opts = options || RANGE_TAB_OPTIONS;
  const selected = Number(selectedValue != null ? selectedValue : RANGE_TAB_DEFAULT);
  return opts
    .map(
      (opt) =>
        `<option value="${opt.value}"${opt.value === selected ? ' selected' : ''}>${opt.label}</option>`,
    )
    .join('');
}

/**
 * @param {Document | HTMLElement} [root]
 */
export function renderRangeTabs(root) {
  const doc = root || (typeof document !== 'undefined' ? document : null);
  if (!doc || typeof doc.querySelectorAll !== 'function') return;
  const rawChainRange = /** @type {{ _chainRange?: unknown }} */ (globalThis)._chainRange;
  const selectedRange = typeof rawChainRange !== 'undefined'
    ? Number(rawChainRange)
    : RANGE_TAB_DEFAULT;
  doc.querySelectorAll('[data-range-tabs]').forEach((el) => {
    el.innerHTML = buildRangeTabsHtml(RANGE_TAB_OPTIONS, selectedRange);
  });
}
