"""Decision thresholds and compatibility exports.

Extracted from decision_engine.py so signal_builder.py, confidence.py, and
strategy_selection.py can import T / ActiveSignal / DecisionResult without
reaching into decision_engine.py itself. Output contracts now live in
``core.domain`` while these imports remain compatible.
"""

from __future__ import annotations
from core.domain import ActiveSignal, DecisionResult


# ── Thresholds ────────────────────────────────────────────────────────────────
# Tune per symbol: BANKNIFTY → MP_GRAVITY ~150, OI_VEL_STRONG ~0.20

class T:
    # PCR: PE_OI / CE_OI
    # HIGH PCR (>1.2) → heavy put writing → BULLISH
    # LOW  PCR (<0.8) → heavy call writing → BEARISH
    PCR_BULL_EXTREME  = 1.40   # very strong bullish
    PCR_BULL          = 1.20
    PCR_BEAR          = 0.80
    PCR_BEAR_EXTREME  = 0.60   # very strong bearish
    PCR_CONTRARIAN_HIGH = 1.65 # stretched bullish sentiment — contrarian pullback watch
    PCR_CONTRARIAN_LOW  = 0.50 # stretched bearish sentiment — contrarian bounce watch
    PCR_NEUTRAL_HI    = 1.10
    PCR_NEUTRAL_LO    = 0.90

    VIX_LOW    = 13.0          # sell-premium regime
    VIX_NORMAL = 18.0
    VIX_HIGH   = 22.0          # reduce short gamma
    VIX_PANIC  = 26.0          # long vol only

    MP_GRAVITY      = 80       # pts; strong pull below this
    MP_PIN          = 30       # pts; pin-zone
    OI_VEL_MILD     = 0.08
    OI_VEL_MODERATE = 0.15
    OI_VEL_STRONG   = 0.25
    # Minimum absolute volume required before emitting an OI-velocity alert
    # when volume data is provided (prevents illiquid/tiny-volume strikes
    # like vol=209 from firing alerts just because OI is also small).
    OI_VEL_MIN_VOLUME = 1000

    # Sustained (continuous) buying/selling volume detection across polls.
    SUSTAINED_VOL_MIN_STREAK      = 3
    SUSTAINED_VOL_MIN_DELTA       = 500
    SUSTAINED_VOL_ACCEL_MULT      = 1.5
    SUSTAINED_VOL_MAX_AGE_SECONDS = 900

    IV_LOW     = 30            # iv_rank
    IV_MID     = 50
    IV_HIGH    = 65
    IV_EXTREME = 80

    # Below this confidence (or on WAIT/conflict), a strategy is still
    # computed and shown (so the person can see what the engine WOULD do),
    # but should not be presented as execute-ready.
    CONFIDENCE_EXECUTE_MIN = 40

    # Near-term countertrend guard: if spot has moved this many % against
    # the composite's direction over the last MOMENTUM_LOOKBACK_MIN
    # minutes, treat that as real momentum evidence and clamp the
    # composite toward neutral rather than firing a call against the
    # market's immediate direction. Deliberately smaller/faster than the
    # whole-session spot_chg_pct guard below — that one stays near zero
    # for most of the day and misses exactly this case.
    MOMENTUM_COUNTERTREND_PCT = 0.15
    MOMENTUM_LOOKBACK_MIN = 5
    MOMENTUM_EXTENDED_PCT = 0.20
    MOMENTUM_EXTENDED_LOOKBACK_MIN = 15
    INTRADAY_REVERSAL_PCT = 0.35
    INTRADAY_EXTREME_PULLBACK_MAX_PCT = 0.15

    # IV crush: a fast VIX drop from its recent peak while positions are
    # still open (buildup, not unwinding) — the classic post-event trap
    # where Vega losses eat a correctly-directioned Delta gain.
    IV_CRUSH_WINDOW_SECONDS = 300   # look back this far for the recent peak
    IV_CRUSH_PCT            = 8.0   # % drop from peak that counts as a crush
    IV_CRUSH_MAX_AGE_SECONDS = 900  # prune history older than this


__all__ = ["T", "ActiveSignal", "DecisionResult"]
