"""Unified read-only demat holdings fetcher across all 8 brokers.

Reuses each broker's existing authenticated session. Never exposes secrets,
and normalizes every row into a shared schema with invested/current/P&L totals.
"""
from __future__ import annotations

import csv
import logging
import math
import os
from typing import Any, Optional

from brokers.provider_registry import normalize_provider
from core.errors import BrokerError

logger = logging.getLogger(__name__)


def _extract_isin(row: dict[str, Any], *extra: Any) -> str:
    for val in (
        *extra,
        row.get("isin"),
        row.get("ISIN"),
        row.get("isin_code"),
        row.get("isinCode"),
        row.get("stock_ISIN"),
        row.get("stock_isin"),
    ):
        text = str(val or "").strip().upper()
        if text:
            return text
    return ""


def _num(value) -> Optional[float]:
    if value in (None, "", "-"):
        return None
    try:
        n = float(str(value).replace(",", "").strip())
        return n if math.isfinite(n) else None
    except (TypeError, ValueError):
        return None


def _row(
    *,
    symbol: Any,
    exchange: Any = "",
    isin: Any = "",
    qty: Any = 0,
    t1_qty: Any = 0,
    avg_price: Any = None,
    ltp: Any = None,
    close: Any = None,
    pnl: Any = None,
    day_pnl: Any = None,
    pledged_qty: Any = 0,
) -> dict[str, Any]:
    q = _num(qty) or 0.0
    t1 = _num(t1_qty) or 0.0
    total_q = q + t1 if q >= 0 and t1 >= 0 else q
    avg = _num(avg_price)
    last = _num(ltp)
    prev = _num(close)
    invested = round(avg * total_q, 2) if avg is not None else None
    current = round(last * total_q, 2) if last is not None else None
    calc_pnl = _num(pnl)
    if calc_pnl is None and current is not None and invested is not None:
        calc_pnl = round(current - invested, 2)
    pnl_pct = round((calc_pnl / invested) * 100.0, 2) if (calc_pnl is not None and invested and invested > 0) else None
    calc_day = _num(day_pnl)
    if calc_day is None and last is not None and prev is not None and total_q > 0:
        calc_day = round((last - prev) * total_q, 2)
    return {
        "symbol": str(symbol or "").strip(),
        "exchange": str(exchange or "").strip(),
        "isin": str(isin or "").strip(),
        "qty": total_q,
        "free_qty": q,
        "t1_qty": t1,
        "pledged_qty": _num(pledged_qty) or 0.0,
        "avg_price": avg,
        "ltp": last,
        "close": prev,
        "invested": invested,
        "current_value": current,
        "pnl": calc_pnl,
        "pnl_pct": pnl_pct,
        "day_pnl": calc_day,
    }


def _fetch_smartapi() -> list[dict[str, Any]]:
    from brokers.smartapi import client as sa

    api = sa._session.ensure_session()
    fn = getattr(api, "allholding", None) or getattr(api, "holding", None)
    resp = fn() if callable(fn) else {}
    data = resp.get("data") if isinstance(resp, dict) else []
    if isinstance(data, dict):
        rows = data.get("holdings") or []
    elif isinstance(data, list):
        rows = data
    else:
        rows = []
    return [
        _row(
            symbol=r.get("tradingsymbol"),
            exchange=r.get("exchange"),
            isin=r.get("isin"),
            qty=r.get("quantity"),
            t1_qty=r.get("t1quantity"),
            avg_price=r.get("averageprice"),
            ltp=r.get("ltp"),
            close=r.get("close"),
            pnl=r.get("profitandloss"),
            pledged_qty=r.get("collateralquantity"),
        )
        for r in rows if isinstance(r, dict)
    ]


def _fetch_upstox() -> list[dict[str, Any]]:
    from brokers.upstox import client as ux

    rows = ux.get_holdings() or []
    return [
        _row(
            symbol=r.get("trading_symbol") or r.get("tradingsymbol"),
            exchange=r.get("exchange"),
            isin=r.get("isin"),
            qty=r.get("quantity"),
            t1_qty=r.get("t1_quantity"),
            avg_price=r.get("average_price"),
            ltp=r.get("last_price"),
            close=r.get("close_price"),
            pnl=r.get("pnl"),
            day_pnl=(_num(r.get("day_change")) * (_num(r.get("quantity")) or 0)) if _num(r.get("day_change")) is not None else None,
            pledged_qty=r.get("collateral_quantity"),
        )
        for r in rows if isinstance(r, dict)
    ]


def _fetch_kite() -> list[dict[str, Any]]:
    from brokers.kite import client as kt

    rows = kt._session.ensure_session().holdings() or []
    return [
        _row(
            symbol=r.get("tradingsymbol"),
            exchange=r.get("exchange"),
            isin=r.get("isin"),
            qty=r.get("quantity"),
            t1_qty=r.get("t1_quantity"),
            avg_price=r.get("average_price"),
            ltp=r.get("last_price"),
            close=r.get("close_price"),
            pnl=r.get("pnl"),
            day_pnl=(_num(r.get("day_change")) * (_num(r.get("quantity")) or 0)) if _num(r.get("day_change")) is not None else None,
            pledged_qty=r.get("collateral_quantity"),
        )
        for r in rows if isinstance(r, dict)
    ]


def _fetch_shoonya() -> list[dict[str, Any]]:
    from brokers.shoonya import client as sh

    api = sh._session.api
    fn = getattr(api, "get_holdings", None)
    rows = fn() if callable(fn) else []
    if not isinstance(rows, list):
        rows = []
    out = []
    for r in rows:
        if not isinstance(r, dict):
            continue
        ts = (r.get("exch_tsym") or [{}])[0] if isinstance(r.get("exch_tsym"), list) and r.get("exch_tsym") else {}
        out.append(_row(
            symbol=ts.get("tsym") or r.get("tsym"),
            exchange=ts.get("exch") or r.get("exch"),
            isin=_extract_isin(r, ts.get("isin"), ts.get("ISIN")),
            qty=r.get("holdqty") or r.get("npoadqty"),
            t1_qty=r.get("btstqty"),
            avg_price=r.get("upldprc"),
            ltp=r.get("ltp") or r.get("c"),
            close=r.get("c"),
            pledged_qty=r.get("colqty"),
        ))
    return out


def _fetch_breeze() -> list[dict[str, Any]]:
    from brokers.breeze import client as br

    api = br._session.api
    rows: list[dict[str, Any]] = []
    errors: list[str] = []

    try:
        resp = api.get_demat_holdings()
        if isinstance(resp, dict):
            if resp.get("Error"):
                errors.append(f"demat: {resp['Error']}")
            if isinstance(resp.get("Success"), list):
                rows = [r for r in resp["Success"] if isinstance(r, dict)]
    except Exception as exc:
        errors.append(f"demat: {exc}")

    # Fall back to portfolio holdings (NSE/BSE) when demat holdings returns empty or fails.
    if not rows:
        seen: set[str] = set()
        for exch in ("NSE", "BSE"):
            try:
                resp = api.get_portfolio_holdings(exch, "", "", "", "")
                if isinstance(resp, dict) and isinstance(resp.get("Success"), list):
                    for r in resp["Success"]:
                        if not isinstance(r, dict):
                            continue
                        dedup_key = str(
                            r.get("stock_ISIN") or r.get("isin") or r.get("stock_code") or r.get("symbol") or ""
                        ).strip().upper()
                        if dedup_key and dedup_key in seen:
                            continue
                        if dedup_key:
                            seen.add(dedup_key)
                        r = dict(r)
                        r.setdefault("exchange_code", exch)
                        rows.append(r)
            except Exception as exc:
                errors.append(f"portfolio({exch}): {exc}")

    if not rows and errors:
        raise BrokerError(f"Breeze holdings failed: {'; '.join(errors)}")

    return [
        _row(
            symbol=r.get("stock_code") or r.get("symbol"),
            exchange=r.get("exchange_code") or "NSE",
            isin=_extract_isin(r),
            qty=r.get("quantity") if r.get("quantity") is not None else r.get("available_quantity"),
            avg_price=r.get("average_cost_price") if r.get("average_cost_price") is not None else (r.get("average_price") or r.get("purchase_price")),
            ltp=r.get("current_price") if r.get("current_price") is not None else (r.get("current_market_price") or r.get("ltp")),
            pledged_qty=r.get("pledge_quantity") or r.get("blocked_quantity") or 0,
        )
        for r in rows
    ]


def _fetch_groww() -> list[dict[str, Any]]:
    from brokers.groww import client as gw

    resp = gw._session.request("GET", f"{gw.API_BASE}/holdings/user", max_retries=1)
    payload = resp.get("payload") if isinstance(resp, dict) and isinstance(resp.get("payload"), dict) else (resp if isinstance(resp, dict) else {})
    rows = payload.get("holdings") if isinstance(payload, dict) else (resp.get("payload") if isinstance(resp.get("payload"), list) else [])
    if not isinstance(rows, list):
        rows = []
    return [
        _row(
            symbol=r.get("trading_symbol") or r.get("symbol"),
            exchange=r.get("exchange") or "NSE",
            isin=_extract_isin(r),
            qty=r.get("quantity"),
            t1_qty=r.get("t1_quantity"),
            avg_price=r.get("average_price"),
            ltp=r.get("ltp") or r.get("last_price"),
            pledged_qty=r.get("pledge_quantity") or r.get("demat_locked_quantity"),
        )
        for r in rows if isinstance(r, dict)
    ]


def _fetch_paytm() -> list[dict[str, Any]]:
    from brokers.paytm import client as pm

    resp = pm._session.request("GET", f"{pm.API_BASE}/holdings/v1/get-user-holdings-data", max_retries=1)
    data = resp.get("data") if isinstance(resp, dict) else None
    if isinstance(data, dict):
        rows = data.get("results") or data.get("holdings") or []
    elif isinstance(data, list):
        rows = data
    else:
        rows = []
    return [
        _row(
            symbol=r.get("display_name") or r.get("nse_symbol") or r.get("bse_symbol") or r.get("symbol"),
            exchange=r.get("exchange") or "NSE",
            isin=_extract_isin(r),
            qty=r.get("quantity") or r.get("demat_qty"),
            t1_qty=r.get("t1_quantity") or r.get("t1_qty"),
            avg_price=r.get("cost_price") or r.get("avg_price"),
            ltp=r.get("last_traded_price") or r.get("last_price") or r.get("ltp"),
            close=r.get("close_price"),
            pledged_qty=r.get("pledge_qty"),
        )
        for r in rows if isinstance(r, dict)
    ]


_KOTAK_ISIN_CACHE: dict[str, Any] = {"sig": None, "by_token": {}, "by_symbol": {}}


def _kotak_isin_maps() -> tuple[dict[str, str], dict[str, str]]:
    """Build cached (by_token, by_symbol) ISIN lookups from Kotak's cached CM CSVs."""
    try:
        from brokers.kotak._md.scrip_master import _FO_CACHE_DIR
        cache_dir = _FO_CACHE_DIR
    except Exception:
        return {}, {}
    paths = [
        os.path.join(cache_dir, name)
        for name in ("nse_cm.csv", "bse_cm.csv")
        if os.path.exists(os.path.join(cache_dir, name))
    ]
    if not paths:
        return {}, {}
    sig = tuple((p, os.path.getmtime(p)) for p in paths)
    if _KOTAK_ISIN_CACHE["sig"] == sig:
        return _KOTAK_ISIN_CACHE["by_token"], _KOTAK_ISIN_CACHE["by_symbol"]

    by_token: dict[str, str] = {}
    by_symbol: dict[str, str] = {}
    for path in paths:
        try:
            with open(path, encoding="utf-8", errors="ignore") as fh:
                reader = csv.DictReader(fh)
                for row in reader:
                    isin = str(row.get("pISIN") or "").strip().upper()
                    if not isin:
                        continue
                    tok = str(row.get("pSymbol") or "").strip()
                    if tok:
                        by_token.setdefault(tok, isin)
                    for key_col in ("pTrdSymbol", "pSymbolName"):
                        sym_val = str(row.get(key_col) or "").strip().upper()
                        if not sym_val:
                            continue
                        by_symbol.setdefault(sym_val, isin)
                        if "-" in sym_val:
                            base = sym_val.rsplit("-", 1)[0].strip()
                            if base:
                                by_symbol.setdefault(base, isin)
        except OSError:
            continue

    _KOTAK_ISIN_CACHE["sig"] = sig
    _KOTAK_ISIN_CACHE["by_token"] = by_token
    _KOTAK_ISIN_CACHE["by_symbol"] = by_symbol
    return by_token, by_symbol


def _resolve_kotak_isin(row: dict[str, Any]) -> str:
    direct = _extract_isin(row, row.get("pISIN"))
    if direct:
        return direct
    by_token, by_symbol = _kotak_isin_maps()
    if not by_token and not by_symbol:
        return ""
    for tok_key in ("exchangeIdentifier", "instrumentToken", "token", "pSymbol", "securityId"):
        tok = str(row.get(tok_key) or "").strip()
        if tok and tok in by_token:
            return by_token[tok]
    for sym_key in ("trdSym", "symbol", "displaySymbol", "pTrdSymbol", "pSymbolName"):
        sym = str(row.get(sym_key) or "").strip().upper()
        if not sym:
            continue
        if sym in by_symbol:
            return by_symbol[sym]
        if "-" in sym:
            base = sym.rsplit("-", 1)[0].strip()
            if base in by_symbol:
                return by_symbol[base]
    return ""


def _fetch_kotak() -> list[dict[str, Any]]:
    from brokers.kotak.client import _session

    resp = _session.client.holdings()
    data = resp.get("data") if isinstance(resp, dict) else (resp if isinstance(resp, list) else [])
    if not isinstance(data, list):
        data = []
    return [
        _row(
            symbol=r.get("displaySymbol") or r.get("symbol") or r.get("trdSym"),
            exchange=r.get("exchangeSegment") or r.get("exchange") or "NSE",
            isin=_resolve_kotak_isin(r),
            qty=r.get("quantity") or r.get("holdQty"),
            avg_price=r.get("averagePrice") or r.get("avgPrc"),
            ltp=r.get("closingPrice") or r.get("ltp"),
            close=r.get("closingPrice"),
            pledged_qty=r.get("pledgeQty"),
        )
        for r in data if isinstance(r, dict)
    ]


_FETCHERS = {
    "SMARTAPI": _fetch_smartapi,
    "UPSTOX": _fetch_upstox,
    "KITE": _fetch_kite,
    "SHOONYA": _fetch_shoonya,
    "BREEZE": _fetch_breeze,
    "GROWW": _fetch_groww,
    "PAYTM": _fetch_paytm,
    "KOTAK": _fetch_kotak,
}


def get_holdings(broker_key: str) -> dict[str, Any]:
    """Fetch normalized demat holdings and totals for ``broker_key``."""
    key = normalize_provider(broker_key)
    fetcher = _FETCHERS.get(key)
    if fetcher is None:
        raise BrokerError(f"Holdings unavailable for {key!r}")
    rows = fetcher()
    invested_total = sum(r["invested"] for r in rows if r.get("invested") is not None)
    has_invested = any(r.get("invested") is not None for r in rows)
    current_total = sum(r["current_value"] for r in rows if r.get("current_value") is not None)
    has_current = any(r.get("current_value") is not None for r in rows)
    pnl_total = sum(r["pnl"] for r in rows if r.get("pnl") is not None)
    has_pnl = any(r.get("pnl") is not None for r in rows)
    day_total = sum(r["day_pnl"] for r in rows if r.get("day_pnl") is not None)
    has_day = any(r.get("day_pnl") is not None for r in rows)
    pnl_pct = round((pnl_total / invested_total) * 100.0, 2) if (has_pnl and has_invested and invested_total > 0) else None
    return {
        "broker": key,
        "holdings": rows,
        "count": len(rows),
        "invested_total": round(invested_total, 2) if has_invested else None,
        "current_total": round(current_total, 2) if has_current else None,
        "pnl_total": round(pnl_total, 2) if has_pnl else None,
        "pnl_pct": pnl_pct,
        "day_pnl_total": round(day_total, 2) if has_day else None,
    }
