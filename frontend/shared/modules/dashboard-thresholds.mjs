// Institutional Activity near/far band thresholds shared across views.

export const INST_THRESHOLDS = Object.freeze({
  near: Object.freeze({ oiMult: 1.75, volRatioMax: 40, blockVal: 1.2 }),
  // Far strikes are more prone to low-liquidity and lottery-style noise.
  // Require materially stronger OI and a lower turnover ratio before
  // labeling them institutional activity.
  far: Object.freeze({ oiMult: 2.25, volRatioMax: 30, blockVal: 1.8 }),
});
