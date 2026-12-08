import * as formatters from './formatters.mjs';
import * as domUtils from './dom-utils.mjs';
import * as metrics from './metrics.mjs';
import * as smartMoney from './smart-money.mjs';
import * as marketStructure from './market-structure.mjs';
import * as thresholds from './dashboard-thresholds.mjs';
import * as rangeTabs from './range-tabs.mjs';

/**
 * Expose pure module exports onto `globalThis` once at bundle startup
 * while remaining classic scripts are incrementally migrated to ES modules.
 */
export function installLegacyGlobals(target = globalThis) {
  Object.assign(
    target,
    formatters,
    domUtils,
    metrics,
    smartMoney,
    marketStructure,
    thresholds,
    rangeTabs,
  );
  if (typeof document !== 'undefined') {
    rangeTabs.renderRangeTabs();
  }
  return target;
}

installLegacyGlobals(globalThis);
