"""Forward-outcome validation for archived directional confirmation factors."""

from __future__ import annotations

import json
from collections import defaultdict

import pandas as pd

from backtest.snapshot_logger import MARKET_HISTORY_DB_PATH

MIN_REVIEW_SAMPLES = 200
MIN_REVIEW_SESSIONS = 20
MIN_FACTOR_DIRECTIONAL_SAMPLES = 100


def validate_confirmation_history(
    symbol: str,
    *,
    horizon_minutes: int = 5,
    start: str | None = None,
    end: str | None = None,
    db_path: str = MARKET_HISTORY_DB_PATH,
    flat_band_pct: float = 0.05,
) -> dict:
    """Measure whether each stored confirmation direction aligned with
    subsequent underlying movement. This is a forward-outcome diagnostic,
    not a strategy P&L backtest and not a weight-fitting routine.
    """
    from backtest.snapshot_logger import load_option_price_snapshots

    frame = load_option_price_snapshots(symbol, start=start, end=end, db_path=db_path)
    if frame.empty:
        return {
            "symbol": symbol,
            "horizonMinutes": horizon_minutes,
            "archiveSnapshots": 0,
            "samples": 0,
            "sessions": 0,
            "validationReadiness": "insufficient_history",
            "minimumsForReview": {
                "nonOverlappingSamples": MIN_REVIEW_SAMPLES,
                "sessions": MIN_REVIEW_SESSIONS,
                "directionalSamplesPerFactor": MIN_FACTOR_DIRECTIONAL_SAMPLES,
            },
            "factors": {},
        }

    frame["snapshot_time"] = pd.to_datetime(frame["snapshot_time"], errors="coerce", utc=True)
    frame = frame.dropna(subset=["snapshot_time"]).sort_values("snapshot_time")
    points = frame[["snapshot_time", "spot"]].drop_duplicates("snapshot_time").dropna(subset=["spot"])
    times = points["snapshot_time"].tolist()
    spots = points["spot"].astype(float).tolist()
    timestamp_index = {ts: idx for idx, ts in enumerate(times)}
    outcomes = defaultdict(lambda: {"samples": 0, "directional": 0, "hits": 0, "return_sum_pct": 0.0})
    eligible = 0
    sessions = set()
    last_selected_by_session = {}

    for timestamp, group in frame.groupby("snapshot_time", sort=True):
        session_date = timestamp.tz_convert("Asia/Kolkata").date()
        prior = last_selected_by_session.get(session_date)
        if prior is not None and timestamp < prior + pd.Timedelta(int(horizon_minutes), unit="m"):
            continue
        index = timestamp_index.get(timestamp)
        if index is None:
            continue
        target = pd.Timestamp(timestamp) + pd.Timedelta(int(horizon_minutes), unit="m")
        future_index = points["snapshot_time"].searchsorted(target, side="left")
        if future_index >= len(times) or spots[index] <= 0:
            continue
        future_time = times[future_index]
        if future_time.tz_convert("Asia/Kolkata").date() != timestamp.tz_convert("Asia/Kolkata").date():
            continue
        if future_time - target > pd.Timedelta(1, unit="m"):
            continue
        future_pct = (spots[future_index] / spots[index] - 1) * 100
        outcome_direction = "BULLISH" if future_pct > flat_band_pct else "BEARISH" if future_pct < -flat_band_pct else "FLAT"
        decision_json = group["decision_json"].dropna()
        if decision_json.empty:
            continue
        try:
            decision = json.loads(decision_json.iloc[0])
        except (TypeError, ValueError):
            continue
        eligible += 1
        sessions.add(session_date)
        last_selected_by_session[session_date] = timestamp
        for factor_key, output_key in (
            ("priceActionConfirmation", "priceAction"),
            ("volumePriceConfirmation", "volumePrice"),
        ):
            factor = decision.get(factor_key) or {}
            state = str(factor.get("state", "unavailable"))
            direction = str(factor.get("direction", "NEUTRAL")).upper()
            bucket = outcomes[(output_key, state)]
            bucket["samples"] += 1
            bucket["return_sum_pct"] += future_pct
            if direction in {"BULLISH", "BEARISH"} and outcome_direction != "FLAT":
                bucket["directional"] += 1
                bucket["hits"] += int(direction == outcome_direction)

    factors = {}
    for (factor, state), values in sorted(outcomes.items()):
        factors.setdefault(factor, {})[state] = {
            "samples": values["samples"],
            "directionalSamples": values["directional"],
            "directionalHitRate": round(values["hits"] / values["directional"], 4) if values["directional"] else None,
            "averageForwardSpotReturnPct": round(values["return_sum_pct"] / values["samples"], 5) if values["samples"] else None,
        }
    directional_by_factor = {
        factor: sum(values["directional"] for (name, _state), values in outcomes.items() if name == factor)
        for factor in ("priceAction", "volumePrice")
    }
    ready_for_review = (
        eligible >= MIN_REVIEW_SAMPLES
        and len(sessions) >= MIN_REVIEW_SESSIONS
        and all(count >= MIN_FACTOR_DIRECTIONAL_SAMPLES for count in directional_by_factor.values())
    )
    return {
        "symbol": symbol,
        "horizonMinutes": horizon_minutes,
        "flatBandPct": flat_band_pct,
        "maxOutcomeDelayMinutes": 1,
        "archiveSnapshots": len(times),
        "archiveStart": times[0].isoformat() if times else None,
        "archiveEnd": times[-1].isoformat() if times else None,
        "samples": eligible,
        "sessions": len(sessions),
        "directionalSamplesPerFactor": directional_by_factor,
        "validationReadiness": "ready_for_review" if ready_for_review else "insufficient_history",
        "minimumsForReview": {
            "nonOverlappingSamples": MIN_REVIEW_SAMPLES,
            "sessions": MIN_REVIEW_SESSIONS,
            "directionalSamplesPerFactor": MIN_FACTOR_DIRECTIONAL_SAMPLES,
        },
        "factors": factors,
        "note": "Non-overlapping forward outcomes are descriptive only; these minimums permit review, not proof. This does not validate strategy profitability or select weights.",
    }


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("symbol", nargs="?", default="NIFTY")
    parser.add_argument("--horizon-minutes", type=int, default=5)
    parser.add_argument("--start")
    parser.add_argument("--end")
    args = parser.parse_args()
    print(json.dumps(validate_confirmation_history(
        args.symbol,
        horizon_minutes=args.horizon_minutes,
        start=args.start,
        end=args.end,
    ), indent=2))
