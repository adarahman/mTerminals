"""
backtest/snapshot_logger.py
----------------------------
Captures, tick by tick, exactly what decision_engine.py decided — so that
backtest/replay.py has real history to replay auto_executor.py against
instead of none.

Why this exists (read this before deleting it as "just logging"):
Before this module, NOTHING persisted the inputs decision_engine.py's
evaluate() needs (spot, india_vix, basis, fut_signal, combined_view bias,
pcr, max_pain, ...) or its output (bias/confidence/action_type/
suggestedStrike) anywhere beyond the current in-memory tick. The one
existing history store — oi/oi_analysis.py's oi_history_log.parquet —
only has per-strike CE/PE OI/LTP/Volume/IV, which is enough to
mark-to-market a position once you know when it opened and at what
strike, but has no spot/VIX/basis/bias, so it alone cannot reconstruct
what the DecisionEngine would have said on any past tick. There was
therefore no way to backtest decision_engine.py against history — only
against ticks captured from the moment this module started running.
This module records every decision plus a compact, timestamp-aligned
near-ATM option-price history. It does not backfill the past (the data
was not retained); it makes today's data available for future replay.

What's captured: the ALREADY-COMPUTED DecisionResult dict (the same
dict payload["decision"] in mTerminals_json.py sends to the dashboard),
not a fresh re-run of DecisionEngine — replay.py doesn't need to
recompute the decision, only to know what it WAS and feed it through
AutoExecutor.evaluate() exactly as production does, gated by whatever
AutoExecutor config the backtest run is testing. Re-deriving the
decision from raw chain snapshots is a separate, much heavier effort
(would mean persisting full df/df_clean/df_idx/df_fut/vel_df every
tick) that isn't needed for the actual goal here: validating
auto_executor.py's gating + P&L outcome against real decision history.

Storage: SQLite (same CACHE_DIR convention as risk/account_guard.py).
Decision JSON is stored once per timestamp, and option data stores only
the near-ATM band plus the suggested strike to bound write and disk cost.
"""

from __future__ import annotations

import json
import logging
import os
import sqlite3
import threading
from datetime import datetime, timedelta

import pandas as pd

from infrastructure.paths import CACHE_DIR

logger = logging.getLogger(__name__)

DB_PATH = os.path.join(CACHE_DIR, "decision_snapshot_log.db")
MARKET_HISTORY_DB_PATH = os.path.join(CACHE_DIR, "decision_market_history.db")
RETENTION_DAYS = max(1, int(os.getenv("DECISION_SNAPSHOT_RETENTION_DAYS", "45")))
PRUNE_INTERVAL_SECONDS = max(60, int(os.getenv("DECISION_SNAPSHOT_PRUNE_INTERVAL_SECONDS", "3600")))

_lock = threading.Lock()
_schema_ready_for: set[str] = set()
_last_pruned_at: dict[str, datetime] = {}
_market_schema_ready_for: set[str] = set()
_market_last_pruned_at: dict[str, datetime] = {}


_SQLITE_TIMEOUT_S = 15.0
_wal_ready_for: set[str] = set()


def _connect(db_path: str) -> sqlite3.Connection:
    conn = sqlite3.connect(db_path, timeout=_SQLITE_TIMEOUT_S)
    conn.execute(f"PRAGMA busy_timeout={int(_SQLITE_TIMEOUT_S * 1000)}")
    if db_path not in _wal_ready_for:
        try:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute("PRAGMA synchronous=NORMAL")
            _wal_ready_for.add(db_path)
        except sqlite3.OperationalError:
            pass
    return conn


def _ensure_market_schema(db_path: str) -> None:
    if db_path in _market_schema_ready_for:
        return
    with _connect(db_path) as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS option_price_snapshots (
                snapshot_time TEXT NOT NULL,
                symbol TEXT NOT NULL,
                expiry TEXT NOT NULL,
                strike INTEGER NOT NULL,
                spot REAL,
                ce_ltp REAL,
                pe_ltp REAL,
                ce_volume INTEGER,
                pe_volume INTEGER,
                ce_oi INTEGER,
                pe_oi INTEGER,
                PRIMARY KEY (snapshot_time, symbol, expiry, strike)
            )
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS market_decision_snapshots (
                snapshot_time TEXT NOT NULL,
                symbol TEXT NOT NULL,
                expiry TEXT NOT NULL,
                spot REAL,
                decision_json TEXT NOT NULL,
                PRIMARY KEY (snapshot_time, symbol, expiry)
            )
        """)
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_option_price_symbol_time "
            "ON option_price_snapshots (symbol, snapshot_time)"
        )
        columns = {row[1] for row in conn.execute("PRAGMA table_info(option_price_snapshots)")}
        for col_name, col_type in (
            ("ce_chg_oi", "INTEGER"),
            ("pe_chg_oi", "INTEGER"),
            ("ce_iv", "REAL"),
            ("pe_iv", "REAL"),
        ):
            if col_name not in columns:
                conn.execute(f"ALTER TABLE option_price_snapshots ADD COLUMN {col_name} {col_type}")
        if "decision_json" in columns:
            # Migrate early development archives that stored the same decision
            # JSON once per strike; keep only one copy per chain timestamp.
            conn.execute("""
                INSERT OR IGNORE INTO market_decision_snapshots
                (snapshot_time,symbol,expiry,spot,decision_json)
                SELECT snapshot_time,symbol,expiry,MAX(spot),MAX(decision_json)
                FROM option_price_snapshots WHERE decision_json IS NOT NULL
                GROUP BY snapshot_time,symbol,expiry
            """)
    _market_schema_ready_for.add(db_path)


def log_option_price_snapshot(
    frame, *, symbol: str, expiry: str, spot: float,
    snapshot_time: str | None = None, decision_dict: dict | None = None,
    atm: float | None = None, strike_step: float | None = None,
    db_path: str | None = None,
) -> None:
    """Persist one normalized chain sample for later factor-aware replay.

    Stores only fields needed for option price paths and confirmation
    features; the large live dashboard payload and depth ladders are excluded.
    """
    if frame is None or getattr(frame, "empty", True) or not symbol or not expiry:
        return
    db_path = db_path or MARKET_HISTORY_DB_PATH
    try:
        _ensure_market_schema(db_path)
        timestamp = snapshot_time or datetime.now().astimezone().isoformat(timespec="seconds")
        center = float(atm or spot or 0.0)
        step = float(strike_step or 0.0)
        suggested = decision_dict.get("suggestedStrike") if decision_dict else None
        suggested = int(suggested) if suggested else None
        rows = []
        for item in frame.to_dict(orient="records"):
            try:
                strike = int(round(float(item.get("StrikePrice"))))
            except (TypeError, ValueError):
                continue
            if strike <= 0:
                continue
            # Retain enough nearby strikes to cover the confirmation band,
            # likely suggested legs, and moderate spot drift during replay
            # without storing a full, wide chain at every market poll.
            if step > 0 and abs(strike - center) > step * 10 and strike != suggested:
                continue

            def optional_number(value, integer=False):
                try:
                    parsed = float(value)
                    if not pd.notna(parsed):
                        return None
                    return int(parsed) if integer else parsed
                except (TypeError, ValueError):
                    return None

            rows.append((
                timestamp, str(symbol), str(expiry), strike,
                optional_number(spot),
                optional_number(item.get("CE_LTP")),
                optional_number(item.get("PE_LTP")),
                optional_number(item.get("CE_Volume"), integer=True),
                optional_number(item.get("PE_Volume"), integer=True),
                optional_number(item.get("CE_OI"), integer=True),
                optional_number(item.get("PE_OI"), integer=True),
                optional_number(item.get("CE_ChgOI"), integer=True),
                optional_number(item.get("PE_ChgOI"), integer=True),
                optional_number(item.get("CE_IV")),
                optional_number(item.get("PE_IV")),
            ))
        if not rows:
            return
        with _lock, _connect(db_path) as conn:
            if decision_dict:
                conn.execute(
                    "INSERT OR REPLACE INTO market_decision_snapshots "
                    "(snapshot_time,symbol,expiry,spot,decision_json) VALUES (?,?,?,?,?)",
                    (timestamp, str(symbol), str(expiry), optional_number(spot),
                     json.dumps(decision_dict, default=str)),
                )
            conn.executemany(
                "INSERT OR REPLACE INTO option_price_snapshots "
                "(snapshot_time,symbol,expiry,strike,spot,ce_ltp,pe_ltp,"
                "ce_volume,pe_volume,ce_oi,pe_oi,ce_chg_oi,pe_chg_oi,ce_iv,pe_iv) "
                "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                rows,
            )
            now = datetime.now()
            last_pruned = _market_last_pruned_at.get(db_path)
            if last_pruned is None or (now - last_pruned).total_seconds() >= PRUNE_INTERVAL_SECONDS:
                cutoff = (now - timedelta(days=RETENTION_DAYS)).astimezone().isoformat(timespec="seconds")
                conn.execute("DELETE FROM option_price_snapshots WHERE snapshot_time < ?", (cutoff,))
                conn.execute("DELETE FROM market_decision_snapshots WHERE snapshot_time < ?", (cutoff,))
                _market_last_pruned_at[db_path] = now
    except Exception as exc:
        logger.warning("[snapshot_logger] could not persist option price history: %s", exc)


def _exclusive_end_bound(end: str | None) -> str | None:
    """Treat bare YYYY-MM-DD end dates as inclusive through end-of-day."""
    if not end:
        return None
    text = str(end).strip()
    if len(text) == 10 and text[4] == "-" and text[7] == "-":
        try:
            next_day = datetime.strptime(text, "%Y-%m-%d").date() + timedelta(days=1)
            return next_day.isoformat()
        except ValueError:
            return text
    return text


def load_option_price_snapshots(
    symbol: str, *, start: str | None = None, end: str | None = None,
    db_path: str | None = None,
) -> pd.DataFrame:
    """Load chronological option-price rows for historical replay."""
    db_path = db_path or MARKET_HISTORY_DB_PATH
    _ensure_market_schema(db_path)
    query = (
        "SELECT p.snapshot_time,p.symbol,p.expiry,p.strike,p.spot,"
        "p.ce_ltp,p.pe_ltp,p.ce_volume,p.pe_volume,p.ce_oi,p.pe_oi,"
        "p.ce_chg_oi,p.pe_chg_oi,p.ce_iv,p.pe_iv,"
        "d.decision_json AS decision_json FROM option_price_snapshots p "
        "LEFT JOIN market_decision_snapshots d "
        "ON p.snapshot_time=d.snapshot_time AND p.symbol=d.symbol AND p.expiry=d.expiry "
        "WHERE p.symbol = ?"
    )
    params: list = [symbol]
    if start:
        query += " AND p.snapshot_time >= ?"
        params.append(start)
    end_bound = _exclusive_end_bound(end)
    if end_bound:
        query += " AND p.snapshot_time < ?"
        params.append(end_bound)
    query += " ORDER BY p.snapshot_time, p.expiry, p.strike"
    with _connect(db_path) as conn:
        return pd.read_sql_query(query, conn, params=params)


def load_decision_market_snapshots(
    symbol: str, *, start: str | None = None, end: str | None = None,
    db_path: str | None = None,
) -> list[dict]:
    """Return one complete chain sample per decision time with its decision."""
    db_path = db_path or MARKET_HISTORY_DB_PATH
    _ensure_market_schema(db_path)
    query = (
        "SELECT d.snapshot_time,d.symbol,d.expiry,d.spot,d.decision_json,"
        "COUNT(p.strike) AS strike_count FROM market_decision_snapshots d "
        "LEFT JOIN option_price_snapshots p ON d.snapshot_time=p.snapshot_time "
        "AND d.symbol=p.symbol AND d.expiry=p.expiry WHERE d.symbol = ?"
    )
    params: list = [symbol]
    if start:
        query += " AND d.snapshot_time >= ?"
        params.append(start)
    end_bound = _exclusive_end_bound(end)
    if end_bound:
        query += " AND d.snapshot_time < ?"
        params.append(end_bound)
    query += " GROUP BY d.snapshot_time,d.symbol,d.expiry,d.spot,d.decision_json ORDER BY d.snapshot_time"
    with _connect(db_path) as conn:
        rows = conn.execute(query, params).fetchall()
    return [
        {
            "snapshot_time": row[0],
            "symbol": row[1],
            "expiry": row[2],
            "spot": row[3],
            "decision": json.loads(row[4]) if row[4] else {},
            "strike_count": row[5],
        }
        for row in rows
    ]


def _ensure_schema(db_path: str):
    if db_path in _schema_ready_for:
        return
    with _connect(db_path) as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS decision_snapshots (
                snapshot_time      TEXT NOT NULL,
                symbol             TEXT NOT NULL,
                expiry             TEXT,
                dte                INTEGER,
                spot               REAL,
                atm                REAL,
                strike_step        INTEGER,
                lot_size           INTEGER,
                india_vix          REAL,
                bias               TEXT,
                bias_strength      TEXT,
                confidence         INTEGER,
                conflict_flag      INTEGER,
                action_type        TEXT,
                suggested_strike   INTEGER,
                execute_recommended INTEGER,
                strategy_caution   TEXT,
                decision_json      TEXT NOT NULL
            )
        """)
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_decision_snapshots_symbol_time "
            "ON decision_snapshots (symbol, snapshot_time)"
        )
    _schema_ready_for.add(db_path)


def log_decision_snapshot(engine_result, decision_dict: dict, db_path: str | None = None) -> None:
    """Call once per tick, right after payload["decision"] is computed in
    mTerminals_json.py's export_dashboard_json() — engine_result is the
    same EngineResult already passed into DecisionEngine().evaluate(),
    decision_dict is that call's .to_dict() output. Never raises: a
    logging failure must not take down the live tick pipeline (same
    posture as account_guard.py's kill-switch write failure — logged
    loudly, but doesn't propagate).
    """
    if engine_result is None or decision_dict is None:
        return
    db_path = db_path or DB_PATH
    try:
        _ensure_schema(db_path)
        row = (
            str(decision_dict.get("decisionTimestamp") or datetime.now().astimezone().isoformat(timespec="seconds")),
            str(getattr(engine_result, "symbol", "")),
            str(getattr(engine_result, "expiry", "")),
            int(getattr(engine_result, "dte", 0) or 0),
            float(getattr(engine_result, "spot", 0.0) or 0.0),
            float(getattr(engine_result, "atm", 0.0) or 0.0),
            int(getattr(engine_result, "strike_step", 0) or 0),
            int(getattr(engine_result, "lot_size", 0) or 0),
            float(getattr(engine_result, "india_vix", 0.0) or 0.0),
            decision_dict.get("bias"),
            decision_dict.get("biasStrength"),
            int(decision_dict.get("confidence", 0) or 0),
            int(bool(decision_dict.get("conflictFlag"))),
            decision_dict.get("actionType"),
            decision_dict.get("suggestedStrike"),
            int(bool(decision_dict.get("executeRecommended"))),
            decision_dict.get("strategyCaution") or "",
            json.dumps(decision_dict, default=str),
        )
        with _lock, _connect(db_path) as conn:
            conn.execute(
                "INSERT INTO decision_snapshots (snapshot_time, symbol, expiry, dte, "
                "spot, atm, strike_step, lot_size, india_vix, bias, bias_strength, "
                "confidence, conflict_flag, action_type, suggested_strike, "
                "execute_recommended, strategy_caution, decision_json) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                row,
            )
            now = datetime.now()
            last_pruned = _last_pruned_at.get(db_path)
            if last_pruned is None or (now - last_pruned).total_seconds() >= PRUNE_INTERVAL_SECONDS:
                cutoff = (now - timedelta(days=RETENTION_DAYS)).isoformat(timespec="seconds")
                conn.execute(
                    "DELETE FROM decision_snapshots WHERE snapshot_time < ?",
                    (cutoff,),
                )
                _last_pruned_at[db_path] = now
    except Exception as e:
        # Logged, never raised — see docstring.
        logger.warning(f"[snapshot_logger] could not log decision snapshot: {e}")


def load_decision_snapshots(symbol: str, start: str | None = None, end: str | None = None,
                             db_path: str | None = None) -> list[dict]:
    """Chronological list of dict rows for `symbol`, optionally bounded by
    ISO timestamp strings [start, end). Used by backtest/replay.py."""
    db_path = db_path or DB_PATH
    _ensure_schema(db_path)
    query = "SELECT * FROM decision_snapshots WHERE symbol = ?"
    params: list = [symbol]
    if start:
        query += " AND snapshot_time >= ?"
        params.append(start)
    end_bound = _exclusive_end_bound(end)
    if end_bound:
        query += " AND snapshot_time < ?"
        params.append(end_bound)
    query += " ORDER BY snapshot_time ASC"

    with _connect(db_path) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(query, params).fetchall()
    return [dict(r) for r in rows]
