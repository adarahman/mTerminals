"""HTTP adapters for service health and operational metrics."""

import logging
import threading
import time

from aiohttp import web

from server.health import HealthInputs, build_snapshot, log_transition
from server import runtime_state

_LOGGER = logging.getLogger("mterminals.server")
_BG_PROBE_LOCK = threading.Lock()
_BG_PROBE_RUNNING = False
_BG_PROBE_LAST_TS = 0.0
_BG_PROBE_MIN_INTERVAL_S = 60.0


def _schedule_inactive_broker_probe() -> None:
    """Kick off a single-flight background probe for inactive configured brokers.

    Never blocks the HTTP response. Respects provider_status()'s existing
    per-broker TTL cache (180s ready / 900s unavailable), and caps probe
    sweeps to at most once every 60s.
    """
    global _BG_PROBE_RUNNING, _BG_PROBE_LAST_TS
    now = time.monotonic()
    with _BG_PROBE_LOCK:
        if _BG_PROBE_RUNNING or (now - _BG_PROBE_LAST_TS) < _BG_PROBE_MIN_INTERVAL_S:
            return
        _BG_PROBE_RUNNING = True
        _BG_PROBE_LAST_TS = now

    def _run() -> None:
        global _BG_PROBE_RUNNING
        try:
            from brokers.market_data_registry import provider_status

            provider_status(probe_inactive=True)
        except Exception:
            _LOGGER.debug("Background inactive broker probe failed", exc_info=True)
        finally:
            with _BG_PROBE_LOCK:
                _BG_PROBE_RUNNING = False

    threading.Thread(target=_run, name="broker-health-probe", daemon=True).start()

_BROKER_PROVIDERS = [
    "KOTAK",
    "PAYTM",
    "GROWW",
    "UPSTOX",
    "KITE",
    "BREEZE",
    "SHOONYA",
    "SMARTAPI",
    # Public NSE/BSE data has no account login but is still a selectable
    # desktop data source. Include it so the top-bar status poll can show
    # its real POLLING state without waiting for a full market payload.
    "NSE_BSE",
]


async def broker_health(request):
    """Per-provider connectivity classification for the Dashboard's
    broker-health panel.

    Uses the same TTL-backed provider registry as the data-source picker, so
    this endpoint cannot disagree with it. The active provider is probed on
    every refresh; configured inactive providers use the registry's throttled
    real probes, while unconfigured providers remain explicitly unknown.
    """
    # Import lazily so the generic health module remains importable when
    # optional broker SDKs are not installed.
    from brokers.market_data_registry import provider_status

    _schedule_inactive_broker_probe()
    providers = {
        entry["id"]: {
            "provider": entry["id"],
            "ready": entry["ready"],
            "status": entry["status"].lower(),
            "error": entry["error"],
            "active": entry["active"],
        }
        for entry in provider_status()
        if entry["id"] in _BROKER_PROVIDERS
    }

    return web.json_response({"providers": providers})


def log_health_transition(snapshot):
    """Log health changes once; repeated health polls remain quiet."""
    runtime_state.LAST_HEALTH_LOG_STATE = log_transition(
        snapshot, runtime_state.LAST_HEALTH_LOG_STATE, runtime_state.METRICS, _LOGGER
    )

def build_health_snapshot(state, market_session_status, now=None):
    """Construct the health contract from one coordinator state snapshot."""
    from server.commodity_prices_api import get_commodity_persistence_status

    return build_snapshot(
        HealthInputs(
            process_started_at=state["process_started_at"],
            market_session_status=market_session_status,
            poll_seconds=state["poll_seconds"],
            last_payload=state["last_payload"],
            last_payload_at=state["last_payload_at"],
            connected_clients=state["connected_clients"],
            symbol=state["symbol"], expiry=state["expiry"],
            broker_services_enabled=state["broker_services_enabled"],
            data_source=state["data_source"],
            live_feed_provider=state["live_feed_provider"],
            live_feed_active=state["live_feed_active"],
            pipeline_status=state["pipeline_status"],
            smartapi_connected=state["smartapi_connected"],
            upstox_connected=state["upstox_connected"],
            shoonya_connected=state["shoonya_connected"],
            commodity_persistence=get_commodity_persistence_status(),
        ), now=now,
    )


async def health_handler(_request, *, snapshot, record_transition):
    payload = snapshot()
    record_transition(payload)
    return web.json_response(payload, status=200 if payload["status"] == "ok" else 503)


async def metrics_handler(_request, *, metrics):
    return web.json_response(metrics.snapshot())
