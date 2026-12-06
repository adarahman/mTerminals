import assert from 'node:assert/strict';
import fs from 'node:fs';

const source = fs.readFileSync(new URL('../Dashboard/chain/chain-template.js', import.meta.url), 'utf8');
const dashboardRenderer = fs.readFileSync(new URL('../Dashboard/chain/chain-dashboard-renderer.js', import.meta.url), 'utf8');
const strategyView = fs.readFileSync(new URL('../Dashboard/strategy-view.js', import.meta.url), 'utf8');

assert.match(source, /Evidence Confidence/, 'confidence must be labelled as evidence confidence');
assert.match(source, /dec\.evidenceCoverage/, 'decision view must consume backend evidence coverage');
assert.match(source, /dec\.contributors/, 'decision view must expose backend contributors');
assert.match(source, /decision-engine-evidence-factor-weight/,
  'decision evidence must show weights in a separate aligned column');
assert.match(source, /<span>Factor<\/span><span>Value<\/span><span>Weight<\/span>/,
  'decision evidence must use distinct factor, value, and weight columns');
assert.match(source, /role: 'confirmation'/,
  'confirmation factors must remain distinct from weighted directional contributors');
assert.match(source, /price_action_confirmation/,
  'decision evidence must expose the price-action confirmation factor');
assert.match(source, /volume_price_confirmation/,
  'decision evidence must expose the volume/price confirmation factor');
assert.match(source, /\['futures', 'Futures positioning', 18\]/,
  'decision detail must retain a visible futures-positioning row when evidence is missing');
assert.match(source, /dec\.degraded/, 'decision view must expose degraded state');
assert.match(source, /dec\.missingInputs/, 'decision view must expose missing inputs');
assert.match(source, /dec\.tradeability/, 'decision view must consume backend tradeability');
assert.match(source, /dec\.tradeabilityReason/, 'decision view must consume backend tradeability reason');
assert.match(source, /dec\.confirmationLevels/, 'decision view must consume backend confirmation levels');
assert.match(source, /<small>India VIX<\/small><strong class="decision-vix-value">\$\{vixPopupHtml\}/,
  'decision evidence popup must display India VIX value and change info with the summary metrics');
assert.match(source, /d\.indiaVixChgPct/, 'decision evidence popup must read indiaVixChgPct');
assert.doesNotMatch(dashboardRenderer, /renderDecisionActionBarHtml|decision-sticky-plan/, 'Home must not repeat the decision as a second summary block');
assert.match(source, /cas-unavailable/, 'NIFTY CAS must remain visible when the indicative value is unavailable');
assert.match(source, /casCoverageLabel/, 'unavailable CAS state must expose received constituent coverage');
assert.match(source, /cas\.reason !== 'outside_cas_window'/,
  'NIFTY CAS badge must stay hidden outside the auction window');
assert.doesNotMatch(source, /confidence\s*=\s*.*(?:pcr|oi_score|composite)/i,
  'frontend must not recompute decision confidence');
assert.match(source, /escapeHtml\(s\.text\)/,
  'active signal text must be escaped before insertion into the dashboard');
assert.match(source, /escapeHtml\(c\.label \|\| c\.key \|\| 'Evidence'\)/,
  'expanded contributor labels must be escaped before insertion');
assert.match(source, /data-signal-id=/,
  'active signals must expose their stable backend identity');
assert.match(source, /signalObservedAt/,
  'active signals must expose their observation time');
assert.match(source, /signalFreshness/,
  'active signals must show current feed freshness');
assert.match(dashboardRenderer, /d\.decision\.suggestedStrategy/,
  'strategy section must default to the Decision Engine recommendation');
assert.match(strategyView, /this\.selectionTouched = true/,
  'manual strategy selection must remain under user control');
assert.match(strategyView, /onclick="ptExecuteDecisionStrategy\(\)"/,
  'strategy-panel execution must submit the Decision Engine strategy');
assert.match(strategyView, /decision\.autoStrategy/,
  'strategy panel must identify the exact Engine Pick being executed');
assert.match(strategyView, /payoff preview below is for simulation/,
  'simulated payoff legs must be distinguished from the executable Engine Pick');
assert.doesNotMatch(strategyView, /ptExecuteLeg\(/,
  'simulated payoff legs must not bypass the Decision Engine execution path');

console.log('Decision contracts passed');
