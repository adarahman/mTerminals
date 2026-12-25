"""Read-only NSE cash equity stock quote and fundamentals endpoint."""

from __future__ import annotations

import asyncio
import logging
import math
import re
import time
from typing import Any, Callable
from urllib.parse import quote

from aiohttp import web

logger = logging.getLogger(__name__)

_EQUITY_SYMBOL_RE = re.compile(r"^[A-Z0-9][A-Z0-9 &._'-]{0,63}$")
_EQUITY_NAME_ALIASES: dict[str, str] = {
    "NATIONAL STOCK EXCHANGE OF INDIA": "NSE",
    "NATIONAL STOCK EXCHANGE OF INDIA LTD": "NSE",
    "NATIONAL STOCK EXCHANGE OF INDIA LIMITED": "NSE",
    "NATIONAL STOCK EXCHANGE": "NSE",
}


def _resolve_equity_symbol(raw: str) -> str:
    sym = _clean_text(raw).upper()
    return _EQUITY_NAME_ALIASES.get(sym, sym)
CACHE_TTL_SECONDS = 10.0
FINANCIALS_CACHE_TTL_SECONDS = 300.0
_YAHOO_CRUMB_CACHE: dict[str, Any] = {"crumb": None, "session": None, "ts": 0.0}
_YAHOO_CRUMB_TTL = 1800.0
_CR = 1e7  # 1 Crore INR = 10,000,000


def _raw(obj: Any, key: str) -> float | None:
    if not isinstance(obj, dict):
        return None
    node = obj.get(key)
    if isinstance(node, dict):
        return _num(node.get("raw"))
    return _num(node)


def _fmt_date(obj: Any, key: str) -> str:
    if not isinstance(obj, dict):
        return ""
    node = obj.get(key)
    if isinstance(node, dict):
        return _clean_text(node.get("fmt"))
    return _clean_text(node)


def _to_cr(val: float | None) -> float | None:
    if val is None or not math.isfinite(val):
        return None
    return round(val / _CR, 2)


def _get_yahoo_session_and_crumb():
    import requests

    now = time.monotonic()
    if (
        _YAHOO_CRUMB_CACHE["session"] is not None
        and _YAHOO_CRUMB_CACHE["crumb"]
        and now - _YAHOO_CRUMB_CACHE["ts"] < _YAHOO_CRUMB_TTL
    ):
        return _YAHOO_CRUMB_CACHE["session"], _YAHOO_CRUMB_CACHE["crumb"]

    session = requests.Session()
    session.headers.update({
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
    })
    session.get("https://fc.yahoo.com", timeout=6)
    resp = session.get("https://query1.finance.yahoo.com/v1/test/getcrumb", timeout=6)
    crumb = (resp.text or "").strip() if resp.status_code == 200 else ""
    if not crumb or "<" in crumb:
        raise RuntimeError("Yahoo Finance crumb unavailable")
    _YAHOO_CRUMB_CACHE.update(session=session, crumb=crumb, ts=now)
    return session, crumb


def _extract_statement_block(
    inc_rows: list[dict[str, Any]],
    bs_rows: list[dict[str, Any]],
    cf_rows: list[dict[str, Any]],
    *,
    is_quarterly: bool,
) -> dict[str, Any]:
    def _key_date(row: dict[str, Any]) -> str:
        end = row.get("endDate")
        if isinstance(end, dict):
            return _clean_text(end.get("fmt"))
        return _clean_text(end)

    inc_by = {_key_date(r): r for r in inc_rows if _key_date(r)}
    bs_by = {_key_date(r): r for r in bs_rows if _key_date(r)}
    cf_by = {_key_date(r): r for r in cf_rows if _key_date(r)}

    dates = sorted(set(inc_by) | set(bs_by) | set(cf_by))
    if is_quarterly:
        dates = dates[-5:]
    else:
        dates = dates[-5:]

    def _label(iso: str) -> str:
        parts = iso.split("-")
        if len(parts) != 3:
            return iso
        months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
        try:
            m_idx = int(parts[1]) - 1
            m_lbl = months[m_idx] if 0 <= m_idx < 12 else parts[1]
            return f"{m_lbl} '{parts[0][2:]}" if is_quarterly else f"FY {parts[0]}"
        except ValueError:
            return iso

    def _series(mapping: dict[str, dict[str, Any]], field: str) -> list[float | None]:
        return [_to_cr(_raw(mapping.get(d), field)) for d in dates]

    return {
        "periods": [_label(d) for d in dates],
        "rawDates": dates,
        "income": [
            {"label": "Total Revenue", "values": _series(inc_by, "totalRevenue")},
            {"label": "Gross Profit", "values": _series(inc_by, "grossProfit")},
            {"label": "Operating Income", "values": _series(inc_by, "operatingIncome")},
            {"label": "Net Income", "values": _series(inc_by, "netIncome")},
        ],
        "balance": [
            {"label": "Total Assets", "values": _series(bs_by, "totalAssets")},
            {"label": "Current Liabilities", "values": _series(bs_by, "totalCurrentLiabilities")},
            {"label": "Total Equity", "values": _series(bs_by, "totalStockholderEquity")},
        ],
        "cashflow": [
            {"label": "Operating Cash Flow", "values": _series(cf_by, "totalCashFromOperatingActivities")},
            {"label": "Investing Cash Flow", "values": _series(cf_by, "totalCashflowsFromInvestingActivities")},
            {"label": "Financing Cash Flow", "values": _series(cf_by, "totalCashFromFinancingActivities")},
            {"label": "Change in Cash", "values": _series(cf_by, "changeInCash")},
        ],
    }


def _fetch_nse_corp_extras(symbol: str) -> dict[str, Any]:
    try:
        from market.providers.nse_bse_client import nse_request

        encoded = quote(symbol, safe="")
        raw = nse_request(
            f"https://www.nseindia.com/api/top-corp-info?symbol={encoded}&market=equities",
            referer=f"https://www.nseindia.com/get-quotes/equity?symbol={encoded}",
        )
    except Exception:
        return {"recentDividends": [], "shareholding": None}

    if not isinstance(raw, dict):
        return {"recentDividends": [], "shareholding": None}

    actions = (raw.get("corporate_actions") or {}).get("data") or []
    recent_divs = []
    for item in actions:
        if not isinstance(item, dict):
            continue
        purpose = _clean_text(item.get("purpose"))
        if "dividend" in purpose.lower():
            recent_divs.append({"exDate": _clean_text(item.get("exdate")), "purpose": purpose})
        if len(recent_divs) >= 5:
            break

    sh_map = (raw.get("shareholdings_patterns") or {}).get("data") or {}
    shareholding = None
    if isinstance(sh_map, dict) and sh_map:
        latest_key = list(sh_map.keys())[-1]
        rows = sh_map.get(latest_key) or []
        promoter = public = other = None
        for row in rows:
            if not isinstance(row, dict):
                continue
            for k, v in row.items():
                kl = k.lower()
                val = _num(str(v).strip())
                if "promoter" in kl:
                    promoter = val
                elif "public" in kl:
                    public = val
                elif "trust" in kl:
                    other = val
        if promoter is not None or public is not None:
            shareholding = {
                "asOf": _clean_text(latest_key),
                "promoter": promoter,
                "public": public,
                "other": other,
            }

    return {"recentDividends": recent_divs, "shareholding": shareholding}


def _fetch_yahoo_timeseries_fallback(session: Any, ticker: str, is_quarterly: bool) -> dict[str, Any]:
    prefix = "quarterly" if is_quarterly else "annual"
    fields = [
        "TotalRevenue", "OperatingRevenue", "GrossProfit", "OperatingIncome", "NetIncome",
        "TotalAssets", "CurrentLiabilities", "StockholdersEquity",
        "OperatingCashFlow", "InvestingCashFlow", "FinancingCashFlow", "FreeCashFlow",
    ]
    types = ",".join(f"{prefix}{f}" for f in fields)
    resp = session.get(
        f"https://query1.finance.yahoo.com/ws/fundamentals-timeseries/v1/finance/timeseries/{quote(ticker, safe='')}",
        params={"type": types, "period1": 1577836800, "period2": int(time.time()) + 86400},
        timeout=10,
    )
    if resp.status_code != 200:
        return {}
    results = (resp.json() or {}).get("timeseries", {}).get("result") or []
    by_type: dict[str, dict[str, float | None]] = {}
    dates_set: set[str] = set()
    for item in results:
        t_list = (item.get("meta") or {}).get("type") or []
        if not t_list:
            continue
        t_name = t_list[0]
        points = item.get(t_name) or []
        vals: dict[str, float | None] = {}
        for pt in points:
            if not isinstance(pt, dict):
                continue
            dt = _clean_text(pt.get("asOfDate"))
            rv = _raw(pt, "reportedValue")
            if dt and rv is not None:
                vals[dt] = rv
                dates_set.add(dt)
        by_type[t_name] = vals
    dates = sorted(dates_set)[-5:]
    months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

    def _lbl(iso: str) -> str:
        parts = iso.split("-")
        if len(parts) != 3:
            return iso
        try:
            m = int(parts[1]) - 1
            return f"{months[m]} '{parts[0][2:]}" if is_quarterly else f"FY {parts[0]}"
        except Exception:
            return iso

    def _vals(field: str, fallback: str | None = None) -> list[float | None]:
        src = by_type.get(f"{prefix}{field}") or {}
        fb = by_type.get(f"{prefix}{fallback}") or {} if fallback else {}
        return [_to_cr(src.get(d) if src.get(d) is not None else fb.get(d)) for d in dates]

    return {
        "periods": [_lbl(d) for d in dates],
        "rawDates": dates,
        "income": [
            {"label": "Total Revenue", "values": _vals("TotalRevenue", "OperatingRevenue")},
            {"label": "Gross Profit", "values": _vals("GrossProfit")},
            {"label": "Operating Income", "values": _vals("OperatingIncome")},
            {"label": "Net Income", "values": _vals("NetIncome")},
        ],
        "balance": [
            {"label": "Total Assets", "values": _vals("TotalAssets")},
            {"label": "Current Liabilities", "values": _vals("CurrentLiabilities")},
            {"label": "Total Equity", "values": _vals("StockholdersEquity")},
        ],
        "cashflow": [
            {"label": "Operating Cash Flow", "values": _vals("OperatingCashFlow")},
            {"label": "Investing Cash Flow", "values": _vals("InvestingCashFlow")},
            {"label": "Financing Cash Flow", "values": _vals("FinancingCashFlow")},
            {"label": "Free Cash Flow", "values": _vals("FreeCashFlow")},
        ],
    }


def _fetch_yahoo_quote_summary(session: Any, crumb: str, ticker: str, modules: str):
    resp = session.get(
        f"https://query1.finance.yahoo.com/v10/finance/quoteSummary/{quote(ticker, safe='')}",
        params={"crumb": crumb, "modules": modules},
        timeout=10,
    )
    if resp.status_code == 401:
        _YAHOO_CRUMB_CACHE["ts"] = 0.0
        session, crumb = _get_yahoo_session_and_crumb()
        resp = session.get(
            f"https://query1.finance.yahoo.com/v10/finance/quoteSummary/{quote(ticker, safe='')}",
            params={"crumb": crumb, "modules": modules},
            timeout=10,
        )
    if resp.status_code != 200:
        return None, session, crumb
    results = (resp.json() or {}).get("quoteSummary", {}).get("result") or []
    return (results[0] if results else None), session, crumb


def fetch_equity_financials(symbol: str) -> dict[str, Any] | None:
    """Fetch simplified equity financials from Yahoo Finance (.NS, falling back to .BO) + NSE corp info."""
    sym = _clean_text(symbol).upper()
    if sym.endswith((".NS", ".BO")):
        candidates = [sym]
    elif re.fullmatch(r"5\d{5}", sym):
        mapped = _lookup_bse_symbol_for_code(sym)
        if not mapped:
            return None
        candidates = [f"{mapped}.BO"]
    else:
        candidates = [f"{sym}.NS", f"{sym}.BO"]
    session, crumb = _get_yahoo_session_and_crumb()
    modules = (
        "summaryDetail,defaultKeyStatistics,financialData,calendarEvents,"
        "incomeStatementHistory,incomeStatementHistoryQuarterly,"
        "balanceSheetHistory,balanceSheetHistoryQuarterly,"
        "cashflowStatementHistory,cashflowStatementHistoryQuarterly"
    )
    r = None
    ticker = candidates[0]
    for cand in candidates:
        r, session, crumb = _fetch_yahoo_quote_summary(session, crumb, cand, modules)
        if r is not None:
            ticker = cand
            break
    if r is None:
        return None
    sd = r.get("summaryDetail") or {}
    fd = r.get("financialData") or {}
    ks = r.get("defaultKeyStatistics") or {}
    ce = (r.get("calendarEvents") or {}).get("earnings") or {}
    earn_dates = ce.get("earningsDate") or []
    next_earnings = _clean_text(earn_dates[0].get("fmt")) if earn_dates and isinstance(earn_dates[0], dict) else ""

    annual = _fetch_yahoo_timeseries_fallback(session, ticker, is_quarterly=False)
    quarterly = _fetch_yahoo_timeseries_fallback(session, ticker, is_quarterly=True)
    if not annual or not annual.get("periods"):
        annual = _extract_statement_block(
            (r.get("incomeStatementHistory") or {}).get("incomeStatementHistory") or [],
            (r.get("balanceSheetHistory") or {}).get("balanceSheetStatements") or [],
            (r.get("cashflowStatementHistory") or {}).get("cashflowStatements") or [],
            is_quarterly=False,
        )
    if not quarterly or not quarterly.get("periods"):
        quarterly = _extract_statement_block(
            (r.get("incomeStatementHistoryQuarterly") or {}).get("incomeStatementHistory") or [],
            (r.get("balanceSheetHistoryQuarterly") or {}).get("balanceSheetStatements") or [],
            (r.get("cashflowStatementHistoryQuarterly") or {}).get("cashflowStatements") or [],
            is_quarterly=True,
        )

    # Prefer quarterly for the Earnings bar chart; fall back to annual.
    chart_src = quarterly if quarterly.get("periods") else annual
    rev_vals = next((x["values"] for x in chart_src.get("income", []) if x["label"] == "Total Revenue"), [])
    ni_vals = next((x["values"] for x in chart_src.get("income", []) if x["label"] == "Net Income"), [])
    earnings_bars = [
        {
            "period": p,
            "revenue": rev_vals[i] if i < len(rev_vals) else None,
            "netIncome": ni_vals[i] if i < len(ni_vals) else None,
        }
        for i, p in enumerate(chart_src.get("periods", []))
    ]

    nse_extras = (
        _fetch_nse_corp_extras(symbol)
        if ticker.endswith(".NS")
        else {"recentDividends": [], "shareholding": None}
    )

    def _pct(val: float | None) -> float | None:
        return round(val * 100.0, 2) if val is not None else None

    return {
        "symbol": symbol,
        "currency": "INR",
        "unit": "Cr",
        "stale": False,
        "asOf": time.strftime("%Y-%m-%d %H:%M IST"),
        "ratios": {
            "pe": _raw(sd, "trailingPE"),
            "priceToBook": _raw(ks, "priceToBook") or _raw(sd, "priceToBook"),
            "debtToEquity": _raw(fd, "debtToEquity"),
            "roe": _pct(_raw(fd, "returnOnEquity")),
            "roa": _pct(_raw(fd, "returnOnAssets")),
            "dividendYield": _pct(_raw(sd, "dividendYield")),
            "dividendRate": _raw(sd, "dividendRate"),
            "payoutRatio": _pct(_raw(sd, "payoutRatio")),
            "ebitda": _to_cr(_raw(fd, "ebitda")),
            "marketCap": _to_cr(_raw(sd, "marketCap")),
            "eps": _raw(ks, "trailingEps"),
            "forwardEps": _raw(ks, "forwardEps"),
            "currentRatio": _raw(fd, "currentRatio"),
            "grossMargin": _pct(_raw(fd, "grossMargins")),
            "operatingMargin": _pct(_raw(fd, "operatingMargins")),
            "netMargin": _pct(_raw(fd, "profitMargins")),
            "evToEbitda": _raw(ks, "enterpriseToEbitda"),
            "beta": _raw(ks, "beta"),
            "bookValue": _raw(ks, "bookValue"),
            "targetPrice": _raw(fd, "targetMeanPrice"),
            "revenueGrowth": _pct(_raw(fd, "revenueGrowth")),
            "earningsGrowth": _pct(_raw(fd, "earningsGrowth")),
            "exDividendDate": _fmt_date(sd, "exDividendDate"),
            "avgVolume": _raw(sd, "averageVolume"),
            "oneYearChange": _pct(_raw(ks, "52WeekChange")),
            "sharesOutstanding": _to_cr(_raw(ks, "sharesOutstanding")),
            "nextEarningsDate": next_earnings,
            "bid": _raw(sd, "bid"),
            "ask": _raw(sd, "ask"),
        },
        "annual": annual,
        "quarterly": quarterly,
        "earnings": earnings_bars,
        "dividends": {
            "payoutRatio": _pct(_raw(sd, "payoutRatio")),
            "dividendYield": _pct(_raw(sd, "dividendYield")),
            "annualRate": _raw(sd, "dividendRate"),
            "exDate": _fmt_date(sd, "exDividendDate"),
            "recent": nse_extras["recentDividends"],
        },
        "shareholding": nse_extras["shareholding"],
    }


def _num(value: Any) -> float | None:
    if value is None or value == "" or isinstance(value, bool):
        return None
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return None
    return parsed if math.isfinite(parsed) else None


def _clean_text(value: Any) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip()


def _clean_intro_text(value: Any, max_len: int = 1200) -> str:
    text = _clean_text(value)
    if not text or len(text) <= max_len:
        return text
    clipped = text[:max_len]
    last_end = max(clipped.rfind(". "), clipped.rfind("! "), clipped.rfind("? "))
    if last_end >= max_len // 2:
        return clipped[: last_end + 1].strip()
    last_space = clipped.rfind(" ")
    if last_space > 0:
        return clipped[:last_space].rstrip(" ,;:") + "…"
    return clipped.rstrip() + "…"


def normalize_nse_equity_quote(symbol: str, payload: dict[str, Any] | None) -> dict[str, Any] | None:
    """Normalize NSE GetQuoteApi getSymbolData response into a flat JSON shape."""
    rows = payload.get("equityResponse") if isinstance(payload, dict) else None
    if not isinstance(rows, list) or not rows or not isinstance(rows[0], dict):
        return None
    item = rows[0]
    meta = item.get("metaData") if isinstance(item.get("metaData"), dict) else {}
    trade = item.get("tradeInfo") if isinstance(item.get("tradeInfo"), dict) else {}
    price = item.get("priceInfo") if isinstance(item.get("priceInfo"), dict) else {}
    sec = item.get("secInfo") if isinstance(item.get("secInfo"), dict) else {}

    ltp = _num(trade.get("lastPrice"))
    if ltp is None:
        ltp = _num(meta.get("closePrice"))
    if ltp is None or ltp <= 0:
        return None

    return {
        "symbol": _clean_text(meta.get("symbol") or symbol).upper(),
        "companyName": _clean_text(meta.get("companyName") or symbol),
        "isin": _clean_text(meta.get("isinCode")),
        "series": _clean_text(meta.get("series") or "EQ"),
        "macro": _clean_text(sec.get("macro")),
        "sector": _clean_text(sec.get("sector")),
        "industry": _clean_text(sec.get("industryInfo")),
        "basicIndustry": _clean_text(sec.get("basicIndustry")),
        "index": _clean_text(sec.get("index")),
        "ltp": round(ltp, 2),
        "change": _num(meta.get("change")),
        "pctChange": _num(meta.get("pChange")),
        "open": _num(meta.get("open")),
        "high": _num(meta.get("dayHigh")),
        "low": _num(meta.get("dayLow")),
        "prevClose": _num(meta.get("previousClose")),
        "vwap": _num(meta.get("averagePrice")),
        "yearHigh": _num(price.get("yearHigh")),
        "yearLow": _num(price.get("yearLow")),
        "yearHighDate": _clean_text(price.get("yearHightDt") or price.get("yearHighDt")),
        "yearLowDate": _clean_text(price.get("yearLowDt")),
        "priceBand": _clean_text(price.get("priceBand")),
        "dailyVol": _num(price.get("cmDailyVolatility")),
        "annualVol": _num(price.get("cmAnnualVolatility")),
        "volume": _num(trade.get("totalTradedVolume")),
        "tradedValue": _num(trade.get("totalTradedValue")),
        "marketCap": _num(trade.get("totalMarketCap")),
        "freeFloatCap": _num(trade.get("ffmc")),
        "deliveryQty": _num(trade.get("deliveryquantity")),
        "deliveryPct": _num(trade.get("deliveryToTradedQuantity")),
        "faceValue": _num(trade.get("faceValue")),
        "impactCost": _num(trade.get("impactCost")),
        "applicableMargin": _num(trade.get("applicableMargin")),
        "pe": _num(sec.get("pdSymbolPe")),
        "sectorPe": _num(sec.get("pdSectorPe")),
        "lastUpdated": _clean_text(item.get("lastUpdateTime")),
        "source": "NSE",
        "stale": False,
    }


_BSE_SCRIP_MAP_CACHE: dict[str, Any] = {"mtime": None, "map": None}
_NSE_EQUITY_SET_CACHE: dict[str, Any] = {"mtime": None, "symbols": None}


def _is_nse_listed_equity(symbol: str) -> bool | None:
    """Return True if listed in NSE EQ master, False if absent, None if master unavailable."""
    sym = _clean_text(symbol).upper()
    if not sym:
        return None
    from pathlib import Path

    root = Path(__file__).resolve().parents[2]
    nse_file = root / "NSE_symbols.txt"
    try:
        if not nse_file.exists():
            return None
        mtime = nse_file.stat().st_mtime
        if _NSE_EQUITY_SET_CACHE["symbols"] is None or _NSE_EQUITY_SET_CACHE["mtime"] != mtime:
            symbols: set[str] = set()
            with nse_file.open(encoding="utf-8", errors="ignore") as fh:
                next(fh, None)  # header
                for line in fh:
                    parts = line.strip().split(",")
                    if len(parts) < 6:
                        continue
                    exch, _token, _lot, sym_col, ts_col, instr = parts[:6]
                    if exch.strip().upper() != "NSE" or instr.strip().upper() != "EQ":
                        continue
                    s_up = sym_col.strip().upper()
                    if s_up:
                        symbols.add(s_up)
                    ts_up = ts_col.strip().upper()
                    if ts_up:
                        symbols.add(ts_up[:-3] if ts_up.endswith("-EQ") else ts_up)
            _NSE_EQUITY_SET_CACHE["mtime"] = mtime
            _NSE_EQUITY_SET_CACHE["symbols"] = symbols
        return sym in (_NSE_EQUITY_SET_CACHE["symbols"] or set())
    except OSError:
        return None


def _clean_bse_num(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    text = str(value).strip().replace(",", "").replace("%", "")
    if text in ("", "-", "—", "NA", "N/A", "null", "None"):
        return None
    return _num(text)


def _lookup_bse_scrip_code(symbol: str) -> str | None:
    """Resolve a BSE equity symbol (or 6-digit scrip code) to its BSE scripcode."""
    sym = _clean_text(symbol).upper()
    if not sym:
        return None
    if re.fullmatch(r"5\d{5}", sym):
        return sym
    try:
        from brokers.smartapi.client import _load_scrip_master, _scrip_indexes

        if not _scrip_indexes.get("equity_bse"):
            _load_scrip_master()
        info = (_scrip_indexes.get("equity_bse") or {}).get(sym)
        if info and info.get("token"):
            return str(info["token"])
    except Exception:
        pass

    from pathlib import Path

    root = Path(__file__).resolve().parents[2]
    bse_file = root / "BSE_symbols.txt"
    try:
        if bse_file.exists():
            mtime = bse_file.stat().st_mtime
            if _BSE_SCRIP_MAP_CACHE["map"] is None or _BSE_SCRIP_MAP_CACHE["mtime"] != mtime:
                mapping: dict[str, str] = {}
                with bse_file.open(encoding="utf-8", errors="ignore") as fh:
                    next(fh, None)  # header
                    for line in fh:
                        parts = line.strip().split(",")
                        if len(parts) < 5:
                            continue
                        exch, token, _lot, sym_col, ts_col = parts[:5]
                        if exch.strip().upper() != "BSE":
                            continue
                        tok = token.strip()
                        if not re.fullmatch(r"5\d{5}", tok):
                            continue
                        for key in (sym_col.strip().upper(), ts_col.strip().upper()):
                            if key:
                                mapping.setdefault(key, tok)
                _BSE_SCRIP_MAP_CACHE["mtime"] = mtime
                _BSE_SCRIP_MAP_CACHE["map"] = mapping
            return (_BSE_SCRIP_MAP_CACHE["map"] or {}).get(sym)
    except OSError:
        pass
    return None


def normalize_bse_equity_quote(
    symbol: str,
    header_payload: dict[str, Any] | None,
    trading_payload: dict[str, Any] | None = None,
    *,
    scrip_code: str = "",
) -> dict[str, Any] | None:
    """Normalize BSE getScripHeaderData/w + StockTrading/w payloads to the shared quote shape."""
    if not isinstance(header_payload, dict):
        return None
    curr = header_payload.get("CurrRate") if isinstance(header_payload.get("CurrRate"), dict) else {}
    hdr = header_payload.get("Header") if isinstance(header_payload.get("Header"), dict) else {}
    cmp_info = header_payload.get("Cmpname") if isinstance(header_payload.get("Cmpname"), dict) else {}
    tr = trading_payload if isinstance(trading_payload, dict) else {}

    ltp = _clean_bse_num(curr.get("LTP") or hdr.get("LTP") or tr.get("LTP"))
    if ltp is None or ltp <= 0:
        return None

    prev_close = _clean_bse_num(hdr.get("PrevClose") or tr.get("PrevClose"))
    chg = _clean_bse_num(curr.get("Chg"))
    pct = _clean_bse_num(curr.get("PcChg"))
    if chg is None and prev_close:
        chg = round(ltp - prev_close, 2)
    if pct is None and prev_close:
        pct = round(((ltp - prev_close) / prev_close) * 100.0, 2)

    low_band = _clean_bse_num(tr.get("LowerCktLm"))
    high_band = _clean_bse_num(tr.get("UpperCktLm"))
    price_band = f"{low_band:.2f}-{high_band:.2f}" if low_band and high_band else ""

    mkt_cap_cr = _clean_bse_num(tr.get("MktCapFull"))
    ff_cap_cr = _clean_bse_num(tr.get("MktCapFF"))
    turnover_cr = _clean_bse_num(tr.get("Turnover"))

    # NSE returns Market Cap / FFMC / Traded Value in raw INR; the UI divides by 1e7 for Cr.
    def _from_cr(val: float | None) -> float | None:
        return val * _CR if val is not None else None

    vol = _clean_bse_num(tr.get("TTQ") or tr.get("Volume"))
    group = _clean_text(cmp_info.get("Group") or hdr.get("Group"))
    index_name = _clean_text(cmp_info.get("Index") or hdr.get("Index"))
    company = _clean_text(cmp_info.get("FullN") or cmp_info.get("ShortN") or symbol)
    as_on = _clean_text(hdr.get("Ason") or curr.get("Time"))
    sym_out = _clean_text(cmp_info.get("SEOUrl") or hdr.get("Symbol") or symbol).upper()
    if not sym_out or "/" in sym_out or " " in sym_out:
        sym_out = _clean_text(symbol).upper()

    return {
        "symbol": _clean_text(symbol).upper(),
        "companyName": company,
        "isin": _clean_text(cmp_info.get("ISIN") or hdr.get("ISIN")),
        "series": group or "BSE",
        "macro": "",
        "sector": _clean_text(cmp_info.get("Category") or tr.get("Industry")),
        "industry": _clean_text(tr.get("Industry") or cmp_info.get("Category")),
        "basicIndustry": "",
        "index": index_name or (f"BSE {scrip_code}" if scrip_code else "BSE"),
        "ltp": round(ltp, 2),
        "change": round(chg, 2) if chg is not None else None,
        "pctChange": round(pct, 2) if pct is not None else None,
        "open": _clean_bse_num(hdr.get("Open") or tr.get("Open")),
        "high": _clean_bse_num(hdr.get("High") or tr.get("High")),
        "low": _clean_bse_num(hdr.get("Low") or tr.get("Low")),
        "prevClose": prev_close,
        "vwap": _clean_bse_num(tr.get("WAP")),
        "yearHigh": _clean_bse_num(hdr.get("W52High") or tr.get("FiftyTwoWkHigh_adj") or tr.get("FiftyTwoWkHigh")),
        "yearLow": _clean_bse_num(hdr.get("W52Low") or tr.get("FiftyTwoWkLow_adj") or tr.get("FiftyTwoWkLow")),
        "yearHighDate": _clean_text(tr.get("FiftyTwoWkHigh_adjDt") or tr.get("FiftyTwoWkHighDt")),
        "yearLowDate": _clean_text(tr.get("FiftyTwoWkLow_adjDt") or tr.get("FiftyTwoWkLowDt")),
        "priceBand": price_band,
        "dailyVol": None,
        "annualVol": None,
        "volume": vol,
        "tradedValue": _from_cr(turnover_cr),
        "marketCap": _from_cr(mkt_cap_cr),
        "freeFloatCap": _from_cr(ff_cap_cr),
        "deliveryQty": _clean_bse_num(tr.get("DelivQty")),
        "deliveryPct": _clean_bse_num(tr.get("DelivPer")),
        "faceValue": _clean_bse_num(tr.get("FaceVal") or cmp_info.get("FaceVal")),
        "impactCost": None,
        "applicableMargin": None,
        "pe": _clean_bse_num(tr.get("PE")),
        "sectorPe": None,
        "lastUpdated": as_on,
        "source": "BSE",
        "scripCode": scrip_code,
        "stale": False,
    }


def _lookup_bse_symbol_for_code(scrip_code: str) -> str | None:
    """Resolve a 6-digit BSE scrip code (e.g. '544937') to its BSE symbol ('NSE')."""
    code = _clean_text(scrip_code)
    if not re.fullmatch(r"5\d{5}", code):
        return None
    from pathlib import Path

    bse_file = Path(__file__).resolve().parents[2] / "BSE_symbols.txt"
    try:
        if bse_file.exists():
            with bse_file.open(encoding="utf-8", errors="ignore") as fh:
                next(fh, None)
                for line in fh:
                    parts = line.strip().split(",")
                    if len(parts) >= 5 and parts[0].strip().upper() == "BSE" and parts[1].strip() == code:
                        return parts[3].strip().upper() or parts[4].strip().upper() or None
    except OSError:
        pass
    return None


def normalize_yahoo_bse_equity_quote(
    symbol: str,
    result: dict[str, Any] | None,
    *,
    scrip_code: str = "",
) -> dict[str, Any] | None:
    """Normalize Yahoo Finance quoteSummary (.BO) response into the shared equity quote shape."""
    if not isinstance(result, dict):
        return None
    price = result.get("price") if isinstance(result.get("price"), dict) else {}
    sd = result.get("summaryDetail") if isinstance(result.get("summaryDetail"), dict) else {}
    ap = result.get("assetProfile") if isinstance(result.get("assetProfile"), dict) else {}

    ltp = _raw(price, "regularMarketPrice")
    if ltp is None or ltp <= 0:
        return None

    pct_raw = _raw(price, "regularMarketChangePercent")
    pct_change = round(pct_raw * 100.0, 2) if pct_raw is not None else None
    chg = _raw(price, "regularMarketChange")
    vol = _raw(price, "regularMarketVolume") or _raw(sd, "regularMarketVolume")
    traded_value = round(vol * ltp, 2) if vol is not None and vol > 0 else None
    ts_raw = _raw(price, "regularMarketTime")
    last_updated = ""
    if ts_raw is not None and ts_raw > 0:
        try:
            from datetime import datetime
            from zoneinfo import ZoneInfo

            dt = datetime.fromtimestamp(ts_raw, tz=ZoneInfo("Asia/Kolkata"))
            last_updated = dt.strftime("%d-%b-%Y %H:%M:%S")
        except Exception:
            last_updated = ""

    return {
        "symbol": _clean_text(symbol).upper(),
        "companyName": _clean_text(price.get("longName") or price.get("shortName") or symbol),
        "isin": "",
        "series": "BSE",
        "macro": "",
        "sector": _clean_text(ap.get("sector")),
        "industry": _clean_text(ap.get("industry")),
        "basicIndustry": "",
        "description": _clean_intro_text(ap.get("longBusinessSummary")),
        "index": f"BSE {scrip_code}" if scrip_code else "BSE",
        "ltp": round(ltp, 2),
        "change": round(chg, 2) if chg is not None else None,
        "pctChange": pct_change,
        "open": _raw(price, "regularMarketOpen") or _raw(sd, "open"),
        "high": _raw(price, "regularMarketDayHigh") or _raw(sd, "dayHigh"),
        "low": _raw(price, "regularMarketDayLow") or _raw(sd, "dayLow"),
        "prevClose": _raw(price, "regularMarketPreviousClose") or _raw(sd, "previousClose"),
        "vwap": None,
        "yearHigh": _raw(sd, "fiftyTwoWeekHigh"),
        "yearLow": _raw(sd, "fiftyTwoWeekLow"),
        "yearHighDate": "",
        "yearLowDate": "",
        "priceBand": "",
        "dailyVol": None,
        "annualVol": None,
        "volume": vol,
        "tradedValue": traded_value,
        "marketCap": _raw(price, "marketCap") or _raw(sd, "marketCap"),
        "freeFloatCap": None,
        "deliveryQty": None,
        "deliveryPct": None,
        "faceValue": None,
        "impactCost": None,
        "applicableMargin": None,
        "pe": _raw(sd, "trailingPE"),
        "sectorPe": None,
        "lastUpdated": last_updated,
        "source": "BSE",
        "scripCode": scrip_code,
        "stale": False,
    }


def fetch_yahoo_bse_equity_quote(symbol: str, *, scrip_code: str = "") -> dict[str, Any] | None:
    """Fallback BSE equity quote via Yahoo Finance (.BO) when api.bseindia.com rejects requests (e.g. 403)."""
    sym = _clean_text(symbol).upper()
    if sym.endswith(".BO"):
        ticker = sym
        base_sym = sym[:-3]
    elif re.fullmatch(r"5\d{5}", sym):
        scrip_code = scrip_code or sym
        mapped = _lookup_bse_symbol_for_code(sym)
        if not mapped:
            return None
        base_sym = mapped
        ticker = f"{mapped}.BO"
    else:
        base_sym = sym
        ticker = f"{sym}.BO"
        scrip_code = scrip_code or (_lookup_bse_scrip_code(sym) or "")

    session, crumb = _get_yahoo_session_and_crumb()
    result, _session, _crumb = _fetch_yahoo_quote_summary(
        session, crumb, ticker, "price,summaryDetail,assetProfile"
    )
    if result is None:
        return None
    return normalize_yahoo_bse_equity_quote(base_sym, result, scrip_code=scrip_code)


def fetch_bse_equity_quote(symbol: str) -> dict[str, Any] | None:
    """Fetch cash equity quote from BSE India APIs, falling back to Yahoo (.BO) if blocked."""
    from market.providers.nse_bse_client import bse_request

    scrip_code = _lookup_bse_scrip_code(symbol)
    if scrip_code:
        header = bse_request(
            "https://api.bseindia.com/BseIndiaAPI/api/getScripHeaderData/w",
            params={"Debtflag": "", "scripcode": scrip_code, "seriesid": ""},
        )
        if header:
            trading = bse_request(
                "https://api.bseindia.com/BseIndiaAPI/api/StockTrading/w",
                params={"scripcode": scrip_code},
            )
            normalized = normalize_bse_equity_quote(symbol, header, trading, scrip_code=scrip_code)
            if normalized is not None:
                return normalized
    try:
        return fetch_yahoo_bse_equity_quote(symbol, scrip_code=scrip_code or "")
    except Exception as exc:
        logger.warning("Yahoo .BO equity quote fallback failed for %s: %s", symbol, exc)
        return None


def fetch_nse_equity_quote(symbol: str) -> dict[str, Any] | None:
    """Fetch cash equity quote & fundamentals from NSE NextApi."""
    from market.providers.nse_bse_client import _cache_bust, nse_request

    encoded = quote(symbol, safe="")
    url = _cache_bust(
        "https://www.nseindia.com/api/NextApi/apiClient/GetQuoteApi"
        f"?functionName=getSymbolData&marketType=N&series=EQ&symbol={encoded}"
    )
    referer = f"https://www.nseindia.com/get-quotes/equity?symbol={encoded}"
    raw = nse_request(url, referer=referer)
    return normalize_nse_equity_quote(symbol, raw)


def fetch_equity_quote(symbol: str) -> dict[str, Any] | None:
    """Fetch cash equity quote from NSE first, falling back to BSE (direct API or Yahoo .BO)."""
    sym = _clean_text(symbol).upper()
    if sym.endswith(".BO") or re.fullmatch(r"5\d{5}", sym):
        return fetch_bse_equity_quote(sym)
    if _is_nse_listed_equity(sym) is False and _lookup_bse_scrip_code(sym):
        return fetch_bse_equity_quote(sym)
    nse = fetch_nse_equity_quote(sym)
    if nse is not None:
        return nse
    return fetch_bse_equity_quote(sym)


def fetch_equity_profile(symbol: str) -> dict[str, Any] | None:
    """Fetch brief company business summary from Yahoo Finance assetProfile (.NS, falling back to .BO)."""
    sym = _clean_text(symbol).upper()
    if sym.endswith((".NS", ".BO")):
        candidates = [sym]
    elif re.fullmatch(r"5\d{5}", sym):
        mapped = _lookup_bse_symbol_for_code(sym)
        if not mapped:
            return None
        candidates = [f"{mapped}.BO"]
    else:
        candidates = [f"{sym}.NS", f"{sym}.BO"]

    session, crumb = _get_yahoo_session_and_crumb()
    for cand in candidates:
        result, session, crumb = _fetch_yahoo_quote_summary(session, crumb, cand, "assetProfile")
        if not isinstance(result, dict):
            continue
        ap = result.get("assetProfile") if isinstance(result.get("assetProfile"), dict) else {}
        desc = _clean_intro_text(ap.get("longBusinessSummary"))
        if desc:
            return {
                "symbol": sym,
                "description": desc,
                "sector": _clean_text(ap.get("sector")),
                "industry": _clean_text(ap.get("industry")),
                "website": _clean_text(ap.get("website")),
                "source": "Yahoo",
                "stale": False,
            }
    return None


class EquityStockApi:
    """Serve cached cash-equity stock quotes and fundamentals."""

    def __init__(
        self,
        *,
        fetcher: Callable[[str], dict[str, Any] | None] | None = None,
        financials_fetcher: Callable[[str], dict[str, Any] | None] | None = None,
        profile_fetcher: Callable[[str], dict[str, Any] | None] | None = None,
        cache_ttl_seconds: float = CACHE_TTL_SECONDS,
        financials_cache_ttl_seconds: float = FINANCIALS_CACHE_TTL_SECONDS,
        profile_cache_ttl_seconds: float = 86400.0,
        profile_miss_ttl_seconds: float = 900.0,
    ) -> None:
        self._fetcher = fetcher or fetch_equity_quote
        self._financials_fetcher = financials_fetcher or fetch_equity_financials
        self._profile_fetcher = profile_fetcher or fetch_equity_profile
        self._cache_ttl = float(cache_ttl_seconds)
        self._financials_cache_ttl = float(financials_cache_ttl_seconds)
        self._profile_cache_ttl = float(profile_cache_ttl_seconds)
        self._profile_miss_ttl = float(profile_miss_ttl_seconds)
        self._cache: dict[str, tuple[float, dict[str, Any]]] = {}
        self._financials_cache: dict[str, tuple[float, dict[str, Any]]] = {}
        self._profile_cache: dict[str, tuple[float, dict[str, Any] | None]] = {}

    async def profile(self, request) -> web.Response:
        symbol = _resolve_equity_symbol(request.query.get("symbol") or "")
        if not symbol or not _EQUITY_SYMBOL_RE.match(symbol):
            return web.json_response({"error": "Invalid equity symbol."}, status=400)

        now = time.monotonic()
        cached = self._profile_cache.get(symbol)
        if cached is not None:
            cached_ts, cached_payload = cached
            ttl = self._profile_cache_ttl if cached_payload is not None else self._profile_miss_ttl
            if now - cached_ts < ttl:
                if cached_payload is not None:
                    return web.json_response(cached_payload)
                return web.json_response({"error": f"Profile unavailable for {symbol}."}, status=404)

        try:
            payload = await asyncio.to_thread(self._profile_fetcher, symbol)
        except Exception as exc:
            logger.warning("Equity profile fetch failed for %s: %s", symbol, exc)
            payload = None

        if payload is None:
            if cached is not None and cached[1] is not None:
                return web.json_response({**cached[1], "stale": True})
            self._profile_cache[symbol] = (time.monotonic(), None)
            return web.json_response({"error": f"Profile unavailable for {symbol}."}, status=404)

        self._profile_cache[symbol] = (time.monotonic(), payload)
        return web.json_response(payload)

    async def financials(self, request) -> web.Response:
        symbol = _resolve_equity_symbol(request.query.get("symbol") or "RELIANCE")
        if not symbol or not _EQUITY_SYMBOL_RE.match(symbol):
            return web.json_response({"error": "Invalid equity symbol."}, status=400)

        now = time.monotonic()
        cached = self._financials_cache.get(symbol)
        if cached and now - cached[0] < self._financials_cache_ttl:
            return web.json_response(cached[1])

        try:
            payload = await asyncio.to_thread(self._financials_fetcher, symbol)
        except Exception as exc:
            logger.warning("Equity financials fetch failed for %s: %s", symbol, exc)
            payload = None

        if payload is None:
            if cached:
                return web.json_response({**cached[1], "stale": True})
            return web.json_response(
                {"error": f"Financials unavailable for {symbol}."},
                status=502,
            )

        self._financials_cache[symbol] = (time.monotonic(), payload)
        return web.json_response(payload)

    async def quote(self, request) -> web.Response:
        symbol = _resolve_equity_symbol(request.query.get("symbol") or "RELIANCE")
        if not symbol or not _EQUITY_SYMBOL_RE.match(symbol):
            return web.json_response({"error": "Invalid equity symbol."}, status=400)

        now = time.monotonic()
        cached = self._cache.get(symbol)
        if cached and now - cached[0] < self._cache_ttl:
            return web.json_response(cached[1])

        try:
            payload = await asyncio.to_thread(self._fetcher, symbol)
        except Exception as exc:
            logger.warning("Equity quote fetch failed for %s: %s", symbol, exc)
            payload = None

        if payload is None:
            if cached:
                return web.json_response({**cached[1], "stale": True})
            return web.json_response(
                {"error": f"Equity quote unavailable for {symbol}."},
                status=502,
            )

        self._cache[symbol] = (time.monotonic(), payload)
        return web.json_response(payload)
