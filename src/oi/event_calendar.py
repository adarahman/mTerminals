"""Optional macro/earnings event calendar for proactive Vega / event-crush alerts.

Reads ``runtime/cache/market_events.json`` when present. Expected JSON schema:
``[{"date": "2026-12-30", "symbol": "ALL", "label": "RBI MPC", "impact": "high"}, ...]``
Use ``"symbol": "ALL"`` (or omit ``symbol``) for index-wide macro events
(RBI MPC, Union Budget, Fed FOMC, CPI). Fails gracefully with ``active: False``
when the file is absent or empty.
"""

from __future__ import annotations

import json
import os
from datetime import date, datetime
from typing import Any
from zoneinfo import ZoneInfo

from infrastructure.paths import CACHE_DIR

__all__ = ["EVENT_CALENDAR_PATH", "get_upcoming_events"]

_IST = ZoneInfo("Asia/Kolkata")
EVENT_CALENDAR_PATH = os.path.join(CACHE_DIR, "market_events.json")


def _parse_event_date(raw: Any) -> date | None:
    text = str(raw or "").strip()
    if not text:
        return None
    for fmt in ("%Y-%m-%d", "%d-%b-%Y", "%d-%m-%Y"):
        try:
            return datetime.strptime(text, fmt).date()
        except ValueError:
            continue
    return None


def get_upcoming_events(
    symbol: str,
    *,
    today: date | None = None,
    lookahead_days: int = 3,
    calendar_path: str | None = None,
) -> dict[str, Any]:
    """Return upcoming macro/earnings events matching ``symbol`` within ``lookahead_days``."""
    path = calendar_path or EVENT_CALENDAR_PATH
    ref_day = today or datetime.now(_IST).date()
    sym = str(symbol or "").strip().upper()
    empty: dict[str, Any] = {
        "available": False,
        "active": False,
        "events": [],
        "nearestEvent": None,
        "daysToEvent": None,
        "summary": "",
    }
    if not os.path.exists(path):
        return empty
    try:
        with open(path, encoding="utf-8") as handle:
            raw_events = json.load(handle)
    except (OSError, ValueError, TypeError):
        return empty
    if not isinstance(raw_events, list):
        return empty

    matched: list[dict[str, Any]] = []
    for item in raw_events:
        if not isinstance(item, dict):
            continue
        ev_date = _parse_event_date(item.get("date"))
        if ev_date is None:
            continue
        days_away = (ev_date - ref_day).days
        if days_away < 0 or days_away > max(0, int(lookahead_days)):
            continue
        ev_sym = str(item.get("symbol") or "ALL").strip().upper()
        if ev_sym not in {"ALL", "*", "MARKET", sym}:
            continue
        label = str(item.get("label") or item.get("name") or "Scheduled Event").strip()
        impact = str(item.get("impact") or "medium").strip().lower()
        matched.append({
            "date": ev_date.isoformat(),
            "daysAway": days_away,
            "symbol": ev_sym,
            "label": label,
            "impact": impact,
        })

    matched.sort(key=lambda e: (e["daysAway"], 0 if e["impact"] == "high" else 1))
    if not matched:
        return {**empty, "available": True}

    nearest = matched[0]
    days = nearest["daysAway"]
    when = "today" if days == 0 else ("tomorrow" if days == 1 else f"in {days}d")
    summary = (
        f"Upcoming event: {nearest['label']} {when} ({nearest['date']}) — "
        "elevated Vega / event-crush risk"
    )
    return {
        "available": True,
        "active": True,
        "events": matched[:5],
        "nearestEvent": nearest,
        "daysToEvent": days,
        "summary": summary,
    }
