// Shared Greeks/GEX and range PCR metric helpers (ES module).

/** @typedef {{ strike: number, netGEX?: number }} GreekStrikeRow */
/** @typedef {{ strike: number, ceOI?: number, peOI?: number }} ChainOiRow */
/** @typedef {{ chain?: ChainOiRow[], greeks?: GreekStrikeRow[] }} MetricsDashboardPayload */

/**
 * @param {GreekStrikeRow[] | null | undefined} greeks
 * @returns {number}
 */
export function computeNetGEX(greeks) {
  return (greeks || []).reduce((sum, g) => sum + (g.netGEX || 0), 0);
}

/**
 * @param {GreekStrikeRow[] | null | undefined} greeks
 * @param {number} refPrice
 * @param {(greeks: GreekStrikeRow[] | null | undefined, refPrice: number) => unknown} [findFlipFn]
 * @returns {unknown}
 */
export function computeGammaFlip(greeks, refPrice, findFlipFn) {
  /** @type {((greeks: GreekStrikeRow[] | null | undefined, refPrice: number) => unknown) | null} */
  const globalFlip = /** @type {{ findGammaFlipStrike?: (greeks: GreekStrikeRow[] | null | undefined, refPrice: number) => unknown }} */ (
    globalThis
  ).findGammaFlipStrike || null;
  const resolver = typeof findFlipFn === 'function' ? findFlipFn : globalFlip;
  return resolver ? resolver(greeks, refPrice) : null;
}

/**
 * @param {MetricsDashboardPayload | null | undefined} d
 * @param {ChainOiRow[] | null | undefined} [filteredChain]
 * @param {(d: MetricsDashboardPayload | null | undefined) => ChainOiRow[]} [filterChainFn]
 * @returns {GreekStrikeRow[]}
 */
export function getVisibleRangeGreeks(d, filteredChain, filterChainFn) {
  /** @type {((d: MetricsDashboardPayload | null | undefined) => ChainOiRow[]) | null} */
  const globalFilter = /** @type {{ getFilteredChain?: (d: MetricsDashboardPayload | null | undefined) => ChainOiRow[] }} */ (
    globalThis
  ).getFilteredChain || null;
  const filterChain = typeof filterChainFn === 'function' ? filterChainFn : globalFilter;
  const chain = filteredChain || (filterChain ? filterChain(d) : ((d && d.chain) || []));
  const strikeSet = new Set((chain || []).map((c) => c.strike));
  return ((d && d.greeks) || []).filter((g) => strikeSet.has(g.strike));
}

/**
 * @param {ChainOiRow[] | null | undefined} chain
 * @returns {{ totalCe: number, totalPe: number, pcr: number }}
 */
export function computeRangeChainTotals(chain) {
  const totalCe = (chain || []).reduce((s, r) => s + (r.ceOI || 0), 0);
  const totalPe = (chain || []).reduce((s, r) => s + (r.peOI || 0), 0);
  const pcr = totalPe / (totalCe || 1);
  return { totalCe, totalPe, pcr };
}
