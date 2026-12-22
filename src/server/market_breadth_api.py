"""Read-only NSE broad market breadth and sectoral heatmap endpoint."""

from __future__ import annotations

import asyncio
from concurrent.futures import ThreadPoolExecutor
import logging
import math
import time
from typing import Any, Callable

from aiohttp import web

logger = logging.getLogger(__name__)

BROAD_PRIMARY_INDEX = "NIFTY 500"
BROAD_BENCHMARK_INDICES = (
    "NIFTY 50",
    "NIFTY 500",
    "NIFTY MIDCAP 100",
    "NIFTY SMALLCAP 100",
)
EXTRA_SECTOR_INDICES = frozenset({
    "NIFTY BANK",
    "NIFTY FINANCIAL SERVICES",
})
EXCLUDED_SECTOR_SUBSTRINGS = (
    "NIFTY500 ",
    "MIDSMALL",
    "25/50",
    "EX-BANK",
    "REITS & REALTY",
)
_LABEL_OVERRIDES = {
    "NIFTY FINANCIAL SERVICES": "Fin Services",
    "NIFTY HEALTHCARE INDEX": "Healthcare",
    "NIFTY CONSUMER DURABLES": "Consumer Dur.",
    "NIFTY PRIVATE BANK": "Pvt Bank",
    "NIFTY PSU BANK": "PSU Bank",
    "NIFTY OIL & GAS": "Oil & Gas",
    "NIFTY BANK": "Bank",
    "NIFTY IT": "IT",
    "NIFTY FMCG": "FMCG",
}
CACHE_TTL_SECONDS = 60.0
TOP_SECTORS_COUNT = 3
TOP_DRIVERS_COUNT = 3


def _safe_float(value: Any, default: float = 0.0) -> float:
    try:
        num = float(value)
    except (TypeError, ValueError):
        return default
    return num if math.isfinite(num) else default


def _safe_int(value: Any) -> int:
    try:
        return max(0, int(float(value or 0)))
    except (TypeError, ValueError):
        return 0


def short_sector_label(name: str) -> str:
    upper = str(name or "").strip().upper()
    if upper in _LABEL_OVERRIDES:
        return _LABEL_OVERRIDES[upper]
    cleaned = upper.removeprefix("NIFTY ").removesuffix(" INDEX").strip()
    return cleaned.title() if cleaned else str(name or "").strip()


def _is_primary_sector(row: dict[str, Any]) -> bool:
    name = str(row.get("index") or "").strip().upper()
    if not name:
        return False
    if name in EXTRA_SECTOR_INDICES:
        return True
    if str(row.get("key") or "").strip().upper() != "SECTORAL INDICES":
        return False
    return not any(token in name for token in EXCLUDED_SECTOR_SUBSTRINGS)


def _format_index_row(row: dict[str, Any], *, include_label: bool = False) -> dict[str, Any]:
    advances = _safe_int(row.get("advances"))
    declines = _safe_int(row.get("declines"))
    unchanged = _safe_int(row.get("unchanged"))
    name = str(row.get("index") or "").strip()
    item = {
        "index": name,
        "indexSymbol": str(row.get("indexSymbol") or name).strip(),
        "last": round(_safe_float(row.get("last")), 2),
        "percentChange": round(_safe_float(row.get("percentChange")), 2),
        "advances": advances,
        "declines": declines,
        "unchanged": unchanged,
        "total": advances + declines + unchanged,
    }
    for src_key, out_key in (
        ("open", "open"),
        ("high", "high"),
        ("low", "low"),
        ("previousClose", "prevClose"),
        ("yearHigh", "yearHigh"),
        ("yearLow", "yearLow"),
    ):
        val = _safe_float(row.get(src_key))
        if val > 0:
            item[out_key] = round(val, 2)
    if include_label:
        item["label"] = short_sector_label(name)
    return item


def select_sector_drivers(
    raw_payload: dict[str, Any] | None,
    direction: str,
    limit: int | None = TOP_DRIVERS_COUNT,
) -> list[dict[str, Any]]:
    """Extract top advancing or declining constituent stocks for a sector."""
    records = raw_payload.get("data") if isinstance(raw_payload, dict) else None
    if not isinstance(records, list):
        return []
    candidates: list[dict[str, Any]] = []
    for rec in records:
        if not isinstance(rec, dict):
            continue
        if rec.get("priority") not in (0, "0", None):
            continue
        symbol = str(rec.get("symbol") or "").strip().upper()
        if not symbol or symbol.startswith("NIFTY"):
            continue
        pct = _safe_float(rec.get("pChange"), default=float("nan"))
        if not math.isfinite(pct):
            continue
        if direction == "up" and pct <= 0:
            continue
        if direction == "down" and pct >= 0:
            continue
        candidates.append({
            "symbol": symbol,
            "last": round(_safe_float(rec.get("lastPrice")), 2),
            "change": round(_safe_float(rec.get("change")), 2),
            "pctChange": round(pct, 2),
        })
    candidates.sort(
        key=lambda item: item["pctChange"],
        reverse=(direction == "up"),
    )
    return candidates if limit is None else candidates[:limit]


class MarketBreadthApi:
    """Serve cached NSE broad market breadth and sectoral heatmap snapshots."""

    def __init__(
        self,
        *,
        snapshot_fetcher: Callable[[], Any] | None = None,
        index_fetcher: Callable[[str], Any] | None = None,
        market_stats_fetcher: Callable[[], Any] | None = None,
        cache_ttl_seconds: float = CACHE_TTL_SECONDS,
    ) -> None:
        self._snapshot_fetcher = snapshot_fetcher
        self._index_fetcher = index_fetcher
        self._market_stats_fetcher = market_stats_fetcher
        self._cache_ttl = float(cache_ttl_seconds)
        self._cache: tuple[float, dict[str, Any]] | None = None
        self._sector_drivers_cache: dict[str, tuple[float, dict[str, Any]]] = {}
        self._lock = asyncio.Lock()

    def _get_market_stats_fetcher(self) -> Callable[[], Any] | None:
        if self._market_stats_fetcher is not None:
            return self._market_stats_fetcher
        if self._snapshot_fetcher is not None:
            return None
        from market.providers.nse_bse_client import fetch_market_breadth_snapshot

        return fetch_market_breadth_snapshot

    def _get_snapshot_fetcher(self) -> Callable[[], Any]:
        if self._snapshot_fetcher is not None:
            return self._snapshot_fetcher
        from market.providers.nse_bse_client import fetch_all_indices_snapshot

        return fetch_all_indices_snapshot

    def _get_index_fetcher(self) -> Callable[[str], Any]:
        if self._index_fetcher is not None:
            return self._index_fetcher
        from market.providers.nse_bse_client import fetch_fno_index

        return fetch_fno_index

    def build_payload(self) -> dict[str, Any] | None:
        df = self._get_snapshot_fetcher()()
        if df is None or getattr(df, "empty", True):
            return None
        records = df.to_dict("records")
        by_name = {
            str(row.get("index") or "").strip().upper(): row
            for row in records
        }

        primary_row = by_name.get(BROAD_PRIMARY_INDEX) or by_name.get("NIFTY 50")
        broad = _format_index_row(primary_row) if primary_row else None
        market_stats_fetcher = self._get_market_stats_fetcher()
        if market_stats_fetcher is not None:
            try:
                stats = market_stats_fetcher()
            except Exception as exc:
                logger.warning("Market-wide breadth fetch failed: %s", exc)
                stats = None
            if isinstance(stats, dict) and (stats.get("total") or stats.get("advances") or stats.get("declines")):
                advances = _safe_int(stats.get("advances"))
                declines = _safe_int(stats.get("declines"))
                unchanged = _safe_int(stats.get("unchanged"))
                total = _safe_int(stats.get("total")) or (advances + declines + unchanged)
                broad = {
                    "index": "NSE Stocks Traded",
                    "last": None,
                    "percentChange": None,
                    "advances": advances,
                    "declines": declines,
                    "unchanged": unchanged,
                    "total": total,
                    "asOnDate": str(stats.get("asOnDate") or ""),
                }
        benchmarks = [
            _format_index_row(by_name[name])
            for name in BROAD_BENCHMARK_INDICES
            if name in by_name
        ]
        seen_derivatives: set[str] = set()
        derivative_indices: list[dict[str, Any]] = []
        for row in records:
            if str(row.get("key") or "").strip().upper() != "INDICES ELIGIBLE IN DERIVATIVES":
                continue
            key = str(row.get("index") or "").strip().upper()
            if not key or key in seen_derivatives:
                continue
            seen_derivatives.add(key)
            derivative_indices.append(_format_index_row(row))

        seen_sectors: set[str] = set()
        sectors: list[dict[str, Any]] = []
        for row in records:
            if not _is_primary_sector(row):
                continue
            key = str(row.get("index") or "").strip().upper()
            if key in seen_sectors:
                continue
            seen_sectors.add(key)
            sectors.append(_format_index_row(row, include_label=True))

        sectors.sort(key=lambda item: item["percentChange"], reverse=True)
        top_rising = [
            dict(item)
            for item in sectors
            if item["percentChange"] > 0
        ][:TOP_SECTORS_COUNT]
        top_declining = [
            dict(item)
            for item in sorted(sectors, key=lambda item: item["percentChange"])
            if item["percentChange"] < 0
        ][:TOP_SECTORS_COUNT]

        targets = [(item, "up") for item in top_rising] + [
            (item, "down") for item in top_declining
        ]
        if targets:
            fetcher = self._get_index_fetcher()

            def _load_drivers(entry: tuple[dict[str, Any], str]) -> tuple[dict[str, Any], list[dict[str, Any]]]:
                sector, direction = entry
                query_name = str(sector.get("indexSymbol") or sector["index"]).strip()
                raw = None
                try:
                    raw = fetcher(query_name)
                    if (not isinstance(raw, dict) or not raw.get("data")) and query_name != sector["index"]:
                        raw = fetcher(sector["index"])
                except Exception as exc:
                    logger.warning("Sector constituents fetch failed for %s: %s", query_name, exc)
                    raw = None
                return sector, select_sector_drivers(raw, direction, TOP_DRIVERS_COUNT)

            with ThreadPoolExecutor(max_workers=min(len(targets), 6)) as executor:
                for sector, drivers in executor.map(_load_drivers, targets):
                    sector["drivers"] = drivers

        seen_all: set[str] = set()
        all_indices: list[dict[str, Any]] = []
        for row in records:
            key = str(row.get("index") or "").strip().upper()
            if not key or key in seen_all:
                continue
            seen_all.add(key)
            all_indices.append(_format_index_row(row))

        return {
            "source": "NSE",
            "updatedAt": time.time(),
            "stale": False,
            "broad": broad,
            "benchmarks": benchmarks,
            "derivativeIndices": derivative_indices,
            "sectors": sectors,
            "allIndices": all_indices,
            "topRising": top_rising,
            "topDeclining": top_declining,
        }

    def get_snapshot(self) -> dict[str, Any] | None:
        """Return cached snapshot if fresh, otherwise rebuild and cache it."""
        now = time.monotonic()
        cached = self._cache
        if cached and now - cached[0] < self._cache_ttl:
            return cached[1]
        payload = self.build_payload()
        if payload is not None:
            self._cache = (time.monotonic(), payload)
            return payload
        return {**cached[1], "stale": True} if cached else None

    def build_sector_drivers(self, sector_name: str, direction: str = "") -> dict[str, Any] | None:
        query = str(sector_name or "").strip().upper()
        if not query:
            return None
        snapshot = self.get_snapshot()
        sectors = (snapshot or {}).get("sectors") or []
        matched = next(
            (
                item for item in sectors
                if str(item.get("index") or "").strip().upper() == query
                or str(item.get("indexSymbol") or "").strip().upper() == query
            ),
            None,
        )
        if matched is None:
            return None
        if direction not in ("up", "down"):
            direction = "down" if float(matched.get("percentChange") or 0.0) < 0 else "up"
        query_name = str(matched.get("indexSymbol") or matched["index"]).strip()
        cache_key = f"{query_name}:{direction}:all"
        now = time.monotonic()
        cached = self._sector_drivers_cache.get(cache_key)
        if cached and now - cached[0] < self._cache_ttl:
            return cached[1]
        fetcher = self._get_index_fetcher()
        raw = fetcher(query_name)
        if (not isinstance(raw, dict) or not raw.get("data")) and query_name != matched["index"]:
            raw = fetcher(matched["index"])
        result = {
            "index": matched["index"],
            "indexSymbol": query_name,
            "label": matched.get("label") or short_sector_label(matched["index"]),
            "percentChange": matched.get("percentChange", 0.0),
            "direction": direction,
            "drivers": select_sector_drivers(raw, direction, None),
        }
        self._sector_drivers_cache[cache_key] = (now, result)
        return result

    async def breadth(self, request) -> web.Response:
        sector_param = ""
        direction_param = ""
        if request is not None and getattr(request, "query", None) is not None:
            sector_param = str(request.query.get("sector") or "").strip()
            direction_param = str(request.query.get("direction") or "").strip().lower()
        if sector_param:
            try:
                detail = await asyncio.to_thread(
                    self.build_sector_drivers, sector_param, direction_param
                )
            except Exception as exc:
                logger.warning("Sector drivers fetch failed for %s: %s", sector_param, exc)
                detail = None
            if detail is None:
                return web.json_response(
                    {"error": "Sector constituents are unavailable right now."},
                    status=404,
                )
            return web.json_response(detail)

        now = time.monotonic()
        cached = self._cache
        if cached and now - cached[0] < self._cache_ttl:
            return web.json_response(cached[1])

        async with self._lock:
            now = time.monotonic()
            cached = self._cache
            if cached and now - cached[0] < self._cache_ttl:
                return web.json_response(cached[1])
            try:
                payload = await asyncio.to_thread(self.build_payload)
            except Exception as exc:
                logger.warning("Market breadth fetch failed: %s", exc)
                payload = None
            if payload is None:
                if cached:
                    return web.json_response({**cached[1], "stale": True})
                return web.json_response(
                    {"error": "Broad market breadth and sectoral data are unavailable right now."},
                    status=502,
                )
            self._cache = (time.monotonic(), payload)
            return web.json_response(payload)
