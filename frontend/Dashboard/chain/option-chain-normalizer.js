// Shared wire-format adapter for option rows. Instrument adapters remain
// responsible for contract metadata, baselines, and instrument-specific rules.
function normalizeOptionChainRows(rows = []) {
  const normalized = [];
  (Array.isArray(rows) ? rows : []).forEach((row) => {
    if (!row || typeof row !== 'object') return;
    const side = String(row.type || '').toUpperCase();
    if (side === 'CE' || side === 'PE') {
      normalized.push(row);
      return;
    }
    for (const [key, type] of [['call', 'CE'], ['put', 'PE']]) {
      const leg = row[key];
      if (leg && typeof leg === 'object') {
        normalized.push({ ...leg, strike: row.strike, type });
      }
    }
  });
  return normalized;
}
