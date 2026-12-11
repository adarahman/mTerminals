// Generic stateless DOM query, diff-patch, and click-guard helpers (ES module).

/**
 * @template T
 * @typedef {{ guardKey?: string, bindGuard?: boolean, patchHidden?: boolean, shouldSkip?: (el: HTMLElement) => boolean, preserveState?: (el: HTMLElement) => T, restoreState?: (el: HTMLElement, state: T | undefined) => void }} PatchOuterOptions
 */

/**
 * @param {string} id
 * @returns {HTMLElement | null}
 */
export function $i(id) {
  return document.getElementById(id);
}

/**
 * @param {string} m
 */
export function err(m) {
  const el = $i('err-msg');
  if (el) el.textContent = m;
}

/**
 * @param {string} id
 * @returns {boolean}
 */
export function isModalOpen(id) {
  const el = $i(id);
  return !!(el && el.classList.contains('open'));
}

/**
 * @param {HTMLElement | null | undefined} el
 * @param {string} html
 */
export function setHtmlIfChanged(el, html) {
  if (!el) return;
  if (el.dataset.lastHtml === html) return;
  el.innerHTML = html;
  el.dataset.lastHtml = html;
}

/**
 * @param {HTMLCanvasElement} canvas
 * @param {number} wCss
 * @param {number} hCss
 * @returns {CanvasRenderingContext2D | null}
 */
export function sizeCanvasIfChanged(canvas, wCss, hCss) {
  const dpr = window.devicePixelRatio || 1;
  const key = `${wCss}x${hCss}@${dpr}`;
  const ctx = canvas.getContext('2d');
  if (!ctx || canvas.dataset.sizeKey === key) return ctx;
  canvas.width = wCss * dpr;
  canvas.height = hCss * dpr;
  canvas.style.width = `${wCss}px`;
  canvas.style.height = `${hCss}px`;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.scale(dpr, dpr);
  canvas.dataset.sizeKey = key;
  return ctx;
}

/** @type {Record<string, boolean>} */
const _clickGuardPending = {};

/**
 * @param {HTMLElement | null | undefined} card
 * @param {string} guardKey
 */
export function bindCardClickGuard(card, guardKey) {
  if (!card) return;
  _clickGuardPending[guardKey] = false;
  const actionEls = card.querySelectorAll('button, summary, [onclick]');
  actionEls.forEach((el) => {
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let safetyTimer;
    const clearPending = () => {
      _clickGuardPending[guardKey] = false;
      if (safetyTimer !== undefined) clearTimeout(safetyTimer);
    };
    const setPending = () => {
      _clickGuardPending[guardKey] = true;
      if (safetyTimer !== undefined) clearTimeout(safetyTimer);
      safetyTimer = setTimeout(clearPending, 500);
    };
    el.addEventListener('mousedown', setPending);
    el.addEventListener('keydown', (e) => {
      const keyEvt = /** @type {KeyboardEvent} */ (e);
      if (keyEvt.key === 'Enter' || keyEvt.key === ' ') setPending();
    });
    el.addEventListener('click', clearPending);
  });
}

/**
 * @param {string} guardKey
 * @returns {boolean}
 */
export function isCardClickPending(guardKey) {
  return !!_clickGuardPending[guardKey];
}

/**
 * @template T
 * @param {string} elId
 * @param {() => string} buildHtml
 * @param {PatchOuterOptions<T>} [opts]
 */
export function patchOuterHtmlIfChanged(elId, buildHtml, opts) {
  const options = opts || {};
  const el = document.getElementById(elId);
  if (!el) return;
  if (!options.patchHidden && el.closest?.('[hidden]')) return;
  if (options.guardKey && isCardClickPending(options.guardKey)) return;
  if (options.shouldSkip && options.shouldSkip(el)) return;
  const freshHtml = buildHtml();
  if (el.dataset.lastHtml === freshHtml) return;
  const preserved = options.preserveState ? options.preserveState(el) : undefined;
  el.outerHTML = freshHtml;
  const fresh = document.getElementById(elId);
  if (!fresh) return;
  fresh.dataset.lastHtml = freshHtml;
  if (options.bindGuard && options.guardKey) bindCardClickGuard(fresh, options.guardKey);
  if (options.restoreState) options.restoreState(fresh, preserved);
}
