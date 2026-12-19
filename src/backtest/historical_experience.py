"""Read-only historical analogue & outcome lookup for live decision setups.

Indexes recorded market-hours (Mon-Fri 09:15-15:30 IST) 1-minute snapshots
from ``decision_snapshot_log.db`` and paired option-chain prices from
``decision_market_history.db``, then answers:
"When a similar setup formed in past history, what happened next?"

Observation-only: this module never modifies DecisionEngine scoring,
confidence, action selection, or execution gates.
"""

from __future__ import annotations

import json
import logging
import os
import sqlite3
import threading
import time
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime, timezone
from statistics import mean, median
from typing import Any, Iterable

from infrastructure.paths import CACHE_DIR

DB_PATH = os.path.join(CACHE_DIR, "decision_snapshot_log.db")
MARKET_HISTORY_DB_PATH = os.path.join(CACHE_DIR, "decision_market_history.db")

logger = logging.getLogger(__name__)

CACHE_TTL_SECONDS = max(
    30, int(os.getenv("HISTORICAL_EXPERIENCE_CACHE_TTL_SECONDS", "300"))
)

_PRIORITY_TRAPS = ("max-pain:pin", "wall:pe", "wall:ce", "range-hang")
_ALL_TAG_PREFIXES = (
    "max-pain:pin",
    "wall:pe",
    "wall:ce",
    "range-hang",
    "confirmation:oversold-oi-support",
    "iv-crush",
)

_CACHE_LOCK = threading.Lock()
_INDEX_CACHE: dict[tuple[str, str, str], "_SymbolExperienceIndex"] = {}


def invalidate_historical_experience_cache() -> None:
    """Clear in-memory symbol analogue caches (primarily for tests)."""
    with _CACHE_LOCK:
        _INDEX_CACHE.clear()


def _parse_ist_naive(ts_str: str | None) -> datetime | None:
    if not ts_str:
        return None
    try:
        dt = datetime.fromisoformat(str(ts_str).strip().replace("Z", "+00:00"))
        if dt.tzinfo is not None:
            # Convert aware timestamps to IST (+05:30) before stripping tzinfo.
            from datetime import timedelta

            dt = dt.astimezone(timezone(timedelta(hours=5, minutes=30))).replace(
                tzinfo=None
            )
        return dt
    except (TypeError, ValueError):
        return None


def _in_nse_market_hours(dt: datetime | None) -> bool:
    if dt is None or dt.weekday() >= 5:
        return False
    hhmm = dt.hour * 100 + dt.minute
    return 915 <= hhmm <= 1530


def _dte_bucket(dte: int | None) -> str:
    if dte is None:
        return "2+"
    try:
        val = int(dte)
    except (TypeError, ValueError):
        return "2+"
    if val <= 0:
        return "0"
    if val == 1:
        return "1"
    return "2+"


def _conf_bucket(conf: int | float | None) -> str:
    try:
        val = int(conf or 0)
    except (TypeError, ValueError):
        return "<40"
    if val >= 60:
        return "60+"
    if val >= 40:
        return "40-59"
    return "<40"


def _normalize_regime(regime: str | None) -> str:
    text = str(regime or "").strip()
    return text if text else "Indeterminate"


def _action_direction(action_type: str, bias: str = "") -> int:
    act = str(action_type or "").upper()
    if act in ("SPREAD_BULL", "SELL_PE", "BUY_CE"):
        return 1
    if act in ("SPREAD_BEAR", "SELL_CE", "BUY_PE"):
        return -1
    b = str(bias or "").upper()
    if b == "BULLISH":
        return 1
    if b == "BEARISH":
        return -1
    return 0


def _extract_tags(active_signals: list[dict[str, Any]] | None) -> frozenset[str]:
    tags: set[str] = set()
    for sig in active_signals or ():
        if not isinstance(sig, dict):
            continue
        sid = str(sig.get("id") or "").strip().lower()
        if not sid:
            continue
        for prefix in _ALL_TAG_PREFIXES:
            if sid.startswith(prefix):
                tags.add(
                    "oversold-oi-support"
                    if prefix == "confirmation:oversold-oi-support"
                    else prefix
                )
                break
    return frozenset(tags)


def _normalize_traps_arg(traps: str | Iterable[str] | None) -> list[str]:
    if not traps:
        return []
    if isinstance(traps, str):
        raw = [part.strip().lower() for part in traps.split(",") if part.strip()]
    else:
        raw = [str(part).strip().lower() for part in traps if str(part).strip()]
    normalized: list[str] = []
    for item in raw:
        if item in _PRIORITY_TRAPS or item in ("oversold-oi-support", "iv-crush"):
            if item not in normalized:
                normalized.append(item)
    return normalized


def _leg_mtm_pts(
    legs: list[dict[str, Any]],
    chain_map: dict[int, tuple[float | None, float | None]],
) -> float | None:
    if not legs or not chain_map:
        return None
    total = 0.0
    for leg in legs:
        try:
            strike = int(leg["strike"])
        except (KeyError, TypeError, ValueError):
            return None
        pair = chain_map.get(strike)
        if not pair:
            return None
        otype = str(leg.get("type") or "").upper()
        action = str(leg.get("action") or "").upper()
        ltp = pair[0] if otype == "CE" else pair[1] if otype == "PE" else None
        if ltp is None or ltp <= 0:
            return None
        total += ltp if action == "BUY" else -ltp
    return total


@dataclass(frozen=True)
class _BarRecord:
    day: str
    time_label: str
    min_idx: int
    dte_bucket: str
    spot: float
    action_type: str
    bias: str
    direction: int
    confidence: int
    conf_bucket: str
    conflict: bool
    regime: str
    pa_state: str
    vp_state: str
    tags: frozenset[str]
    is_spell_entry: bool
    spot_signed_fwd: dict[str, float]
    strat_fwd: dict[str, float]


@dataclass
class _SymbolExperienceIndex:
    symbol: str
    built_at: float
    snapshot_mtime: float
    market_mtime: float
    start_day: str | None
    end_day: str | None
    trading_days: int
    bars: tuple[_BarRecord, ...]


def _safe_mtime(path: str | None) -> float:
    if not path:
        return 0.0
    try:
        return os.path.getmtime(path)
    except OSError:
        return 0.0


def _load_market_option_data(
    symbol: str, market_db_path: str
) -> tuple[
    dict[tuple[str, int], tuple[str, str]],
    dict[tuple[str, str], dict[int, tuple[float | None, float | None]]],
]:
    """Load 1-minute (ts, expiry) keys and paired option LTPs for ``symbol``."""
    if not market_db_path or not os.path.exists(market_db_path):
        return {}, {}
    day_min_meta: dict[tuple[str, int], tuple[str, str]] = {}
    selected_ts: set[str] = set()
    prices: dict[tuple[str, str], dict[int, tuple[float | None, float | None]]] = (
        defaultdict(dict)
    )
    try:
        with sqlite3.connect(market_db_path) as conn:
            tables = {
                row[0]
                for row in conn.execute(
                    "SELECT name FROM sqlite_master WHERE type='table'"
                ).fetchall()
            }
            if (
                "market_decision_snapshots" not in tables
                or "option_price_snapshots" not in tables
            ):
                return {}, {}
            rows = conn.execute(
                """
                SELECT snapshot_time, expiry
                FROM market_decision_snapshots
                WHERE symbol = ?
                ORDER BY snapshot_time ASC
                """,
                (symbol,),
            ).fetchall()
            for ts, exp in rows:
                dt = _parse_ist_naive(ts)
                if not _in_nse_market_hours(dt) or not exp:
                    continue
                day_str = dt.date().isoformat()
                min_idx = dt.hour * 60 + dt.minute
                day_min_meta[(day_str, min_idx)] = (str(ts), str(exp))
            if not day_min_meta:
                return {}, {}
            selected_ts = {ts for ts, _ in day_min_meta.values()}

            cursor = conn.execute(
                """
                SELECT snapshot_time, expiry, strike, ce_ltp, pe_ltp
                FROM option_price_snapshots
                WHERE symbol = ?
                """,
                (symbol,),
            )
            for ts, exp, strike, ce_ltp, pe_ltp in cursor:
                if ts not in selected_ts or strike is None:
                    continue
                prices[(str(ts), str(exp))][int(strike)] = (
                    float(ce_ltp) if ce_ltp is not None else None,
                    float(pe_ltp) if pe_ltp is not None else None,
                )
    except Exception as exc:
        logger.warning(
            "[historical_experience] failed loading option history for %s: %s",
            symbol,
            exc,
        )
        return {}, {}
    return day_min_meta, prices


def _build_symbol_index(
    symbol: str,
    db_path: str,
    market_db_path: str,
) -> _SymbolExperienceIndex:
    built_at = time.monotonic()
    snap_mtime = _safe_mtime(db_path)
    mkt_mtime = _safe_mtime(market_db_path)

    if not db_path or not os.path.exists(db_path):
        return _SymbolExperienceIndex(
            symbol=symbol,
            built_at=built_at,
            snapshot_mtime=snap_mtime,
            market_mtime=mkt_mtime,
            start_day=None,
            end_day=None,
            trading_days=0,
            bars=(),
        )

    by_day_min: dict[str, dict[int, tuple[Any, ...]]] = defaultdict(dict)
    try:
        with sqlite3.connect(db_path) as conn:
            tables = {
                row[0]
                for row in conn.execute(
                    "SELECT name FROM sqlite_master WHERE type='table'"
                ).fetchall()
            }
            if "decision_snapshots" not in tables:
                return _SymbolExperienceIndex(
                    symbol=symbol,
                    built_at=built_at,
                    snapshot_mtime=snap_mtime,
                    market_mtime=mkt_mtime,
                    start_day=None,
                    end_day=None,
                    trading_days=0,
                    bars=(),
                )
            rows = conn.execute(
                """
                SELECT snapshot_time, dte, spot, bias, confidence, conflict_flag,
                       action_type, decision_json
                FROM decision_snapshots
                WHERE symbol = ? AND spot IS NOT NULL AND spot > 0
                ORDER BY snapshot_time ASC
                """,
                (symbol,),
            ).fetchall()
            for r in rows:
                dt = _parse_ist_naive(r[0])
                if not _in_nse_market_hours(dt):
                    continue
                day_str = dt.date().isoformat()
                min_idx = dt.hour * 60 + dt.minute
                by_day_min[day_str][min_idx] = (dt, *r[1:])
    except Exception as exc:
        logger.warning(
            "[historical_experience] failed loading decision history for %s: %s",
            symbol,
            exc,
        )
        return _SymbolExperienceIndex(
            symbol=symbol,
            built_at=built_at,
            snapshot_mtime=snap_mtime,
            market_mtime=mkt_mtime,
            start_day=None,
            end_day=None,
            trading_days=0,
            bars=(),
        )

    valid_days = sorted(d for d, mins in by_day_min.items() if len(mins) >= 2)
    if not valid_days:
        return _SymbolExperienceIndex(
            symbol=symbol,
            built_at=built_at,
            snapshot_mtime=snap_mtime,
            market_mtime=mkt_mtime,
            start_day=None,
            end_day=None,
            trading_days=0,
            bars=(),
        )

    day_min_meta, option_prices = _load_market_option_data(symbol, market_db_path)

    records: list[_BarRecord] = []
    for day_str in valid_days:
        day_map = by_day_min[day_str]
        sorted_mins = sorted(day_map.keys())
        last_min = sorted_mins[-1]
        eod_spot = float(day_map[last_min][2])
        eod_meta = day_min_meta.get((day_str, last_min))

        prev_act: str | None = None
        last_spell_by_act: dict[str, int] = {}

        for m in sorted_mins:
            dt, dte, spot_raw, bias_raw, conf_raw, conflict_raw, act_raw, dj_raw = (
                day_map[m]
            )
            spot = float(spot_raw)
            action_type = str(act_raw or "WAIT").upper()
            bias = str(bias_raw or "NEUTRAL").upper()
            direction = _action_direction(action_type, bias)
            # WAIT has no trade direction. Report the actual spot change even
            # when the historical bias happens to be bearish.
            sign = 1.0 if action_type == "WAIT" or direction >= 0 else -1.0

            try:
                dj = json.loads(dj_raw) if dj_raw else {}
            except (TypeError, ValueError):
                dj = {}

            regime = _normalize_regime((dj.get("market") or {}).get("regime"))
            pa_state = str(
                (dj.get("priceActionConfirmation") or {}).get("state") or "unavailable"
            )
            vp_state = str(
                (dj.get("volumePriceConfirmation") or {}).get("state") or "unavailable"
            )
            tags = _extract_tags(dj.get("activeSignals"))

            is_spell_entry = False
            if action_type != prev_act and (
                m - last_spell_by_act.get(action_type, -999) >= 15
            ):
                is_spell_entry = True
                last_spell_by_act[action_type] = m
            prev_act = action_type

            # Forward spot returns (signed in action's favor when directional)
            spot_signed_fwd: dict[str, float] = {}
            for h_key, h_min in (("15m", 15), ("30m", 30), ("60m", 60)):
                target_spot = None
                for delta in (0, 1, -1):
                    cand = day_map.get(m + h_min + delta)
                    if cand is not None:
                        target_spot = float(cand[2])
                        break
                if target_spot is not None:
                    spot_signed_fwd[h_key] = round((target_spot - spot) * sign, 2)
            if last_min - m >= 15:
                spot_signed_fwd["eod"] = round((eod_spot - spot) * sign, 2)

            # Forward option/spread MTM P&L (when paired chain snapshot exists)
            strat_fwd: dict[str, float] = {}
            legs = (dj.get("autoStrategy") or {}).get("legs") or []
            entry_meta = day_min_meta.get((day_str, m))
            if action_type != "WAIT" and legs and entry_meta:
                entry_val = _leg_mtm_pts(legs, option_prices.get(entry_meta, {}))
                if entry_val is not None:
                    entry_exp = entry_meta[1]
                    for h_key, h_min in (("15m", 15), ("30m", 30), ("60m", 60)):
                        target_meta = None
                        for delta in (0, 1, -1):
                            cand_meta = day_min_meta.get((day_str, m + h_min + delta))
                            if cand_meta is not None:
                                target_meta = cand_meta
                                break
                        if target_meta and target_meta[1] == entry_exp:
                            exit_val = _leg_mtm_pts(
                                legs, option_prices.get(target_meta, {})
                            )
                            if exit_val is not None:
                                strat_fwd[h_key] = round(exit_val - entry_val, 2)
                    if (
                        last_min - m >= 15
                        and eod_meta is not None
                        and eod_meta[1] == entry_exp
                    ):
                        exit_eod = _leg_mtm_pts(
                            legs, option_prices.get(eod_meta, {})
                        )
                        if exit_eod is not None:
                            strat_fwd["eod"] = round(exit_eod - entry_val, 2)

            records.append(
                _BarRecord(
                    day=day_str,
                    time_label=f"{dt.hour:02d}:{dt.minute:02d}",
                    min_idx=m,
                    dte_bucket=_dte_bucket(dte),
                    spot=spot,
                    action_type=action_type,
                    bias=bias,
                    direction=direction,
                    confidence=int(conf_raw or 0),
                    conf_bucket=_conf_bucket(conf_raw),
                    conflict=bool(conflict_raw),
                    regime=regime,
                    pa_state=pa_state,
                    vp_state=vp_state,
                    tags=tags,
                    is_spell_entry=is_spell_entry,
                    spot_signed_fwd=spot_signed_fwd,
                    strat_fwd=strat_fwd,
                )
            )

    return _SymbolExperienceIndex(
        symbol=symbol,
        built_at=built_at,
        snapshot_mtime=snap_mtime,
        market_mtime=mkt_mtime,
        start_day=valid_days[0],
        end_day=valid_days[-1],
        trading_days=len(valid_days),
        bars=tuple(records),
    )


def _get_symbol_index(
    symbol: str,
    *,
    db_path: str | None = None,
    market_db_path: str | None = None,
) -> _SymbolExperienceIndex:
    sym = str(symbol or "").strip().upper()
    snap_path = db_path or DB_PATH
    mkt_path = market_db_path or MARKET_HISTORY_DB_PATH
    key = (sym, snap_path, mkt_path)
    now = time.monotonic()

    with _CACHE_LOCK:
        cached = _INDEX_CACHE.get(key)
        if cached is not None and (now - cached.built_at) < CACHE_TTL_SECONDS:
            return cached

    built = _build_symbol_index(sym, snap_path, mkt_path)
    with _CACHE_LOCK:
        _INDEX_CACHE[key] = built
    return built


def _summarize_spot_horizon(bars: list[_BarRecord], h_key: str) -> dict[str, Any] | None:
    vals = [b.spot_signed_fwd[h_key] for b in bars if h_key in b.spot_signed_fwd]
    if not vals:
        return None
    spell_vals = [
        b.spot_signed_fwd[h_key]
        for b in bars
        if b.is_spell_entry and h_key in b.spot_signed_fwd
    ]
    wins = sum(1 for v in vals if v > 0)
    spell_wins = sum(1 for v in spell_vals if v > 0)
    return {
        "samples": len(vals),
        "spells": len(spell_vals),
        "winRatePct": round(wins / len(vals) * 100.0, 1),
        "meanSignedPts": round(mean(vals), 2),
        "medianSignedPts": round(median(vals), 2),
        "spellWinRatePct": (
            round(spell_wins / len(spell_vals) * 100.0, 1) if spell_vals else None
        ),
        "spellMeanSignedPts": round(mean(spell_vals), 2) if spell_vals else None,
    }


def _summarize_strategy_horizon(
    bars: list[_BarRecord], h_key: str
) -> dict[str, Any] | None:
    vals = [b.strat_fwd[h_key] for b in bars if h_key in b.strat_fwd]
    if not vals:
        return None
    spell_vals = [
        b.strat_fwd[h_key]
        for b in bars
        if b.is_spell_entry and h_key in b.strat_fwd
    ]
    wins = sum(1 for v in vals if v > 0)
    spell_wins = sum(1 for v in spell_vals if v > 0)
    return {
        "samples": len(vals),
        "spells": len(spell_vals),
        "winRatePct": round(wins / len(vals) * 100.0, 1),
        "meanPts": round(mean(vals), 2),
        "medianPts": round(median(vals), 2),
        "spellWinRatePct": (
            round(spell_wins / len(spell_vals) * 100.0, 1) if spell_vals else None
        ),
        "spellMeanPts": round(mean(spell_vals), 2) if spell_vals else None,
    }


def _build_modifiers(
    index: _SymbolExperienceIndex,
    *,
    action_type: str,
    direction: int,
    regime: str,
    dte_b: str,
    conf_b: str,
    trap_list: list[str],
) -> list[dict[str, Any]]:
    if action_type == "WAIT" or direction == 0:
        return []
    dir_bars = [
        b for b in index.bars if b.action_type != "WAIT" and b.direction == direction
    ]
    if not dir_bars:
        return []

    modifiers: list[dict[str, Any]] = []

    def add_mod(key: str, label: str, subset: list[_BarRecord], note_prefix: str):
        stat15 = _summarize_spot_horizon(subset, "15m")
        if not stat15 or stat15["samples"] < 5:
            return
        wr = stat15["winRatePct"]
        avg = stat15["meanSignedPts"]
        tone = "caution" if (wr < 45.0 or avg < -2.0) else (
            "positive" if (wr >= 58.0 and avg > 1.5) else "neutral"
        )
        modifiers.append(
            {
                "key": key,
                "tone": tone,
                "label": label,
                "samples": stat15["samples"],
                "spells": stat15["spells"],
                "winRatePct": wr,
                "mean15mPts": avg,
                "detail": (
                    f"{note_prefix}: {wr:.1f}% win @ +15m "
                    f"({avg:+.1f} pts avg, n={stat15['samples']}m)"
                ),
            }
        )

    # 1. Regime modifier
    reg_bars = [b for b in dir_bars if b.regime == regime]
    if direction < 0 and regime == "Long Unwinding":
        add_mod(
            "regime:long_unwinding_bear",
            "Long Unwinding Trap",
            reg_bars,
            "Past bearish setups during Long Unwinding",
        )
    elif direction > 0 and regime in ("Short Covering", "Long Build-up"):
        add_mod(
            f"regime:{regime.lower().replace(' ', '_')}",
            f"{regime} Edge",
            reg_bars,
            f"Past bullish setups in {regime}",
        )

    # 2. Structural trap modifiers active right now
    if direction < 0 and "wall:pe" in trap_list:
        pe_bars = [b for b in dir_bars if "wall:pe" in b.tags]
        add_mod(
            "trap:wall_pe",
            "PE Wall Bounce Risk",
            pe_bars,
            "Past bearish setups near PE wall",
        )
    if direction > 0 and "wall:ce" in trap_list:
        ce_bars = [b for b in dir_bars if "wall:ce" in b.tags]
        add_mod(
            "trap:wall_ce",
            "CE Wall Ceiling Risk",
            ce_bars,
            "Past bullish setups near CE wall",
        )
    if "max-pain:pin" in trap_list:
        mp_bars = [b for b in index.bars if b.action_type != "WAIT" and "max-pain:pin" in b.tags]
        add_mod(
            "trap:max_pain_pin",
            "Max-Pain Snapback Risk",
            mp_bars,
            "Past directional setups inside Max Pain pin",
        )

    # 3. Expiry gamma warning
    if dte_b == "0" and action_type in ("SPREAD_BULL", "SPREAD_BEAR"):
        dte0_bars = [
            b
            for b in index.bars
            if b.dte_bucket == "0" and b.action_type in ("SPREAD_BULL", "SPREAD_BEAR")
        ]
        add_mod(
            "dte:expiry_gamma",
            "Expiry-Day Gamma Risk",
            dte0_bars,
            "DTE=0 credit spreads",
        )

    # 4. High confidence edge
    if conf_b == "60+":
        hi_bars = [
            b
            for b in index.bars
            if b.action_type != "WAIT" and b.confidence >= 60
        ]
        add_mod(
            "conf:60_plus",
            "High-Confidence Tier (60%+)",
            hi_bars,
            "Past setups with confidence >= 60%",
        )

    return modifiers


def _build_verdict(
    *,
    action_type: str,
    match_label: str,
    bars_count: int,
    spells_count: int,
    days_count: int,
    spot_15m: dict[str, Any] | None,
    spot_60m: dict[str, Any] | None,
    strat_eod: dict[str, Any] | None,
    modifiers: list[dict[str, Any]],
) -> dict[str, str]:
    if bars_count == 0:
        return {
            "tone": "neutral",
            "headline": "No similar market-hours instances archived yet",
            "summary": "Continue live polling during market hours to build analogue history.",
        }

    if action_type == "WAIT":
        base_15 = spot_15m or {}
        wr = base_15.get("winRatePct")
        return {
            "tone": "neutral",
            "headline": (
                f"WAIT baseline: {bars_count:,}m across {days_count}d"
                + (f" ({wr:.1f}% up @ +15m)" if wr is not None else "")
            ),
            "summary": (
                f"Engine stood aside. At +15m, spot averaged "
                f"{base_15['meanSignedPts']:+.1f} pts across {base_15['samples']} observations."
                if wr is not None else "Engine stood aside. No complete 15-minute outcomes are available."
            ),
        }

    primary = spot_60m or spot_15m or {}
    wr15 = spot_15m.get("winRatePct") if spot_15m else None
    pts15 = spot_15m.get("meanSignedPts") if spot_15m else None
    wr60 = spot_60m.get("winRatePct") if spot_60m else None
    pts60 = spot_60m.get("meanSignedPts") if spot_60m else None
    low_sample = spells_count < 3 and bars_count < 15

    has_caution_mod = any(m.get("tone") == "caution" for m in modifiers)
    has_positive_mod = any(m.get("tone") == "positive" for m in modifiers)

    ref_wr = wr15 if wr15 is not None else wr60
    ref_pts = pts15 if pts15 is not None else pts60

    if low_sample:
        tone = "neutral"
        headline = f"Limited history ({spells_count} spell{'s' if spells_count != 1 else ''}, {bars_count}m) for {match_label}"
    elif has_caution_mod or (ref_wr is not None and ref_wr < 46.0) or (ref_pts is not None and ref_pts < -2.0):
        tone = "caution"
        stat_text = (
            f"{wr15:.0f}% win ({pts15:+.1f} pts) @ +15m"
            if wr15 is not None and pts15 is not None
            else f"{wr60:.0f}% win @ +60m"
        )
        headline = f"Caution in past analogues: {stat_text}"
    elif (ref_wr is not None and ref_wr >= 56.0 and (ref_pts or 0) > 0) or (
        has_positive_mod and (ref_wr or 0) >= 52.0
    ):
        tone = "positive"
        stat_text = (
            f"{wr60:.0f}% win ({pts60:+.1f} pts) @ +60m"
            if wr60 is not None and pts60 is not None
            else f"{wr15:.0f}% win ({pts15:+.1f} pts) @ +15m"
        )
        headline = f"Favorable past track record: {stat_text}"
    else:
        tone = "neutral"
        stat_text = (
            f"{wr15:.0f}% win ({pts15:+.1f} pts) @ +15m"
            if wr15 is not None and pts15 is not None
            else f"{bars_count}m matched"
        )
        headline = f"Mixed historical outcomes: {stat_text}"

    parts = [f"Matched {spells_count} spell(s) ({bars_count}m across {days_count}d)"]
    if strat_eod is not None:
        parts.append(
            f"Strategy EOD: {strat_eod['winRatePct']:.0f}% win ({strat_eod['meanPts']:+.2f} pts avg, n={strat_eod['samples']}m)"
        )
    if modifiers:
        parts.append(modifiers[0]["detail"])
    return {
        "tone": tone,
        "headline": headline,
        "summary": " · ".join(parts),
    }


def _select_matches(bars, act, regime, dte_bucket, trap):
    """Select the most specific sufficiently populated tier using only supplied bars."""
    same_action = [b for b in bars if b.action_type == act]
    same_regime = [b for b in same_action if b.regime == regime]
    same_dte = [b for b in same_action if b.dte_bucket == dte_bucket]
    both = [b for b in same_regime if b.dte_bucket == dte_bucket]
    tiers = []
    if trap:
        tiers.append(("action_regime_dte_trap", f"{act} · {regime} · DTE {dte_bucket} · {trap}",
                      [b for b in both if trap in b.tags]))
    tiers.extend([
        ("action_regime_dte", f"{act} · {regime} · DTE {dte_bucket}", both),
        ("action_regime", f"{act} · {regime}", same_regime),
        ("action_dte", f"{act} · DTE {dte_bucket}", same_dte),
        ("action_only", f"{act} (all regimes)", same_action),
    ])
    for tier in tiers:
        subset = tier[2]
        if sum(b.is_spell_entry for b in subset) >= 3 or len(subset) >= 15:
            return tier
    return next((tier for tier in tiers if tier[2]), tiers[-1])


def _day_interval(daily, *, iterations=1000):
    """Paired day-cluster bootstrap of the spell-weighted baseline difference."""
    import random

    if len(daily) < 5:
        return None
    rng = random.Random(42)
    values = []
    for _ in range(iterations):
        draw = rng.choices(daily, k=len(daily))
        values.append(sum(total for total, count in draw) / sum(count for total, count in draw))
    values.sort()
    return [round(values[int(.025 * (iterations - 1))], 2),
            round(values[int(.975 * (iterations - 1))], 2)]


def _walk_forward_analytics(bars, act, regime, dte_bucket, trap, direction):
    """Evaluate prior-day-selected tiers on later spell entries.

    Baselines use all same-day, same-hour bars for the same symbol. They are
    descriptive comparisons, and can include matched bars.
    """
    by_day = defaultdict(list)
    baseline = defaultdict(list)
    for b in bars:
        by_day[b.day].append(b)
        hour = (b.min_idx - 555) // 60
        for horizon, signed in b.spot_signed_fwd.items():
            historical_sign = 1 if b.action_type == "WAIT" or b.direction >= 0 else -1
            query_sign = 1 if act == "WAIT" or direction >= 0 else -1
            baseline[(b.day, hour, horizon)].append(signed * historical_sign * query_sign)
    closed_days = {day for day, rows in by_day.items() if max(b.min_idx for b in rows) >= 930}
    baseline_mean = {k: mean(v) for k, v in baseline.items() if v}
    prior = []
    results = defaultdict(lambda: defaultdict(list))
    tiers = defaultdict(int)
    for day in sorted(by_day):
        if len({b.day for b in prior}) >= 5:
            tier, _, training = _select_matches(prior, act, regime, dte_bucket, trap)
            if training:
                tiers[tier] += 1
                # Identify the chosen criteria on the held-out day without
                # selecting a tier using that day's observations.
                for b in by_day[day]:
                    if not b.is_spell_entry or b.action_type != act:
                        continue
                    if tier in ("action_regime_dte_trap", "action_regime_dte", "action_regime") and b.regime != regime:
                        continue
                    if tier in ("action_regime_dte_trap", "action_regime_dte", "action_dte") and b.dte_bucket != dte_bucket:
                        continue
                    if tier == "action_regime_dte_trap" and trap not in b.tags:
                        continue
                    for horizon, outcome in b.spot_signed_fwd.items():
                        if horizon == "eod" and day not in closed_days:
                            continue
                        key = (day, (b.min_idx - 555) // 60, horizon)
                        if key in baseline_mean:
                            historical_sign = 1 if b.action_type == "WAIT" or b.direction >= 0 else -1
                            query_sign = 1 if act == "WAIT" or direction >= 0 else -1
                            results[horizon][day].append((outcome * historical_sign * query_sign,
                                                          baseline_mean[key]))
        prior.extend(by_day[day])
    horizons = {}
    for horizon, days in results.items():
        pairs = [pair for day_pairs in days.values() for pair in day_pairs]
        daily = [(sum(x - y for x, y in day_pairs), len(day_pairs)) for day_pairs in days.values()]
        horizons[horizon] = {
            "spells": len(pairs), "days": len(days),
            "meanMove": round(mean(x for x, _ in pairs), 2),
            "baselineMean": round(mean(y for _, y in pairs), 2),
            "lift": round(mean(x - y for x, y in pairs), 2),
            "liftInterval95": _day_interval(daily),
        }
    return {"method": "Prior-day tier selection; held-out spell entries versus same-day hourly baseline",
            "minimumTrainingDays": 5, "tierDays": dict(tiers), "horizons": horizons,
            "observationOnly": True}


def query_historical_experience(
    symbol: str,
    *,
    action_type: str = "WAIT",
    bias: str = "NEUTRAL",
    regime: str = "Indeterminate",
    dte: int | None = None,
    confidence: int | None = None,
    traps: str | Iterable[str] | None = None,
    pa_state: str = "",
    db_path: str | None = None,
    market_db_path: str | None = None,
) -> dict[str, Any]:
    """Query historical market-hours experience for a setup similar to the live state."""
    sym = str(symbol or "").strip().upper()
    act = str(action_type or "WAIT").strip().upper()
    bias_norm = str(bias or "NEUTRAL").strip().upper()
    reg_norm = _normalize_regime(regime)
    dte_b = _dte_bucket(dte)
    conf_b = _conf_bucket(confidence)
    trap_list = _normalize_traps_arg(traps)
    primary_trap = next((t for t in _PRIORITY_TRAPS if t in trap_list), None)
    direction = _action_direction(act, bias_norm)

    index = _get_symbol_index(sym, db_path=db_path, market_db_path=market_db_path)
    generated_at = datetime.now().astimezone().isoformat(timespec="seconds")

    if not index.bars:
        return {
            "available": False,
            "symbol": sym,
            "generatedAt": generated_at,
            "historyWindow": {
                "start": None,
                "end": None,
                "tradingDays": 0,
                "minuteBars": 0,
            },
            "match": {
                "tier": "none",
                "label": act,
                "exactLabel": f"{act} · {reg_norm} · DTE {dte_b}",
                "bars": 0,
                "spells": 0,
                "days": 0,
                "direction": "BULLISH" if direction > 0 else "BEARISH" if direction < 0 else "NEUTRAL",
            },
            "spotOutcomes": {},
            "strategyOutcomes": {},
            "modifiers": [],
            "recentAnalogues": [],
            "verdict": _build_verdict(
                action_type=act,
                match_label=act,
                bars_count=0,
                spells_count=0,
                days_count=0,
                spot_15m=None,
                spot_60m=None,
                strat_eod=None,
                modifiers=[],
            ),
        }

    chosen_tier, chosen_label, matched = _select_matches(
        index.bars, act, reg_norm, dte_b, primary_trap
    )

    exact_parts = [act, reg_norm, f"DTE {dte_b}"]
    if primary_trap and chosen_tier == "action_regime_dte_trap":
        exact_parts.append(primary_trap)
    exact_label = " · ".join(exact_parts)

    days_count = len({b.day for b in matched})
    spells = [b for b in matched if b.is_spell_entry]
    spells_count = len(spells)

    spot_outcomes: dict[str, Any] = {}
    strategy_outcomes: dict[str, Any] = {}
    for h_key in ("15m", "30m", "60m", "eod"):
        s_stat = _summarize_spot_horizon(matched, h_key)
        if s_stat is not None:
            spot_outcomes[h_key] = s_stat
        opt_stat = _summarize_strategy_horizon(matched, h_key)
        if opt_stat is not None:
            strategy_outcomes[h_key] = opt_stat

    modifiers = _build_modifiers(
        index,
        action_type=act,
        direction=direction,
        regime=reg_norm,
        dte_b=dte_b,
        conf_b=conf_b,
        trap_list=trap_list,
    )

    # Recent non-overlapping spell analogues (fall back to spaced bars if < 3 spells)
    analogue_source = spells if spells else matched[::15]
    recent_analogues = [
        {
            "date": b.day,
            "time": b.time_label,
            "spot": round(b.spot, 2),
            "confidence": b.confidence,
            "regime": b.regime,
            "dteBucket": b.dte_bucket,
            "spot15mPts": b.spot_signed_fwd.get("15m"),
            "spot60mPts": b.spot_signed_fwd.get("60m"),
            "spotEodPts": b.spot_signed_fwd.get("eod"),
            "strategy15mPts": b.strat_fwd.get("15m"),
            "strategyEodPts": b.strat_fwd.get("eod"),
        }
        for b in reversed(analogue_source[-5:])
    ]

    verdict = _build_verdict(
        action_type=act,
        match_label=chosen_label,
        bars_count=len(matched),
        spells_count=spells_count,
        days_count=days_count,
        spot_15m=spot_outcomes.get("15m"),
        spot_60m=spot_outcomes.get("60m"),
        strat_eod=strategy_outcomes.get("eod"),
        modifiers=modifiers,
    )

    return {
        "available": True,
        "symbol": sym,
        "generatedAt": generated_at,
        "historyWindow": {
            "start": index.start_day,
            "end": index.end_day,
            "tradingDays": index.trading_days,
            "minuteBars": len(index.bars),
        },
        "match": {
            "tier": chosen_tier,
            "label": chosen_label,
            "exactLabel": exact_label,
            "bars": len(matched),
            "spells": spells_count,
            "days": days_count,
            "spotOutcomeMode": "spot_change" if act == "WAIT" else "direction_adjusted",
            "priceActionContext": pa_state or None,
            "direction": (
                "BULLISH"
                if direction > 0
                else "BEARISH"
                if direction < 0
                else "NEUTRAL"
            ),
        },
        "validation": _walk_forward_analytics(index.bars, act, reg_norm, dte_b, primary_trap, direction),
        "spotOutcomes": spot_outcomes,
        "strategyOutcomes": strategy_outcomes,
        "modifiers": modifiers,
        "recentAnalogues": recent_analogues,
        "verdict": verdict,
    }
