// Institutional Activity near/far band thresholds shared across views.

export const INST_THRESHOLDS = Object.freeze({
  near: Object.freeze({ oiMult: 1.75, volRatioMax: 40, blockVal: 1.2 }),
  far: Object.freeze({ oiMult: 1.2, volRatioMax: 55, blockVal: 1.8 }),
});
