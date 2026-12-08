"""Daily cached institutional sentiment and market-bias analytics."""

import logging
import time
from datetime import datetime

from storage.caches import MemoCache

logger = logging.getLogger(__name__)

try:
    from analytics.fii_dii_sentiment import get_feature_for_trading_day
except ImportError:
    get_feature_for_trading_day = None

try:
    from analytics.fii_dii_market_bias import get_market_bias_report
except ImportError:
    get_market_bias_report = None

_CACHE_TTL_SECONDS = 300.0
_SENTIMENT_CACHE = MemoCache()
_BIAS_CACHE = MemoCache()
_CACHE_EXPIRY = {"sentiment": 0.0, "bias": 0.0}


def invalidate() -> None:
    """Clear daily institutional caches so fresh post-close EOD files take effect."""
    _SENTIMENT_CACHE.clear()
    _BIAS_CACHE.clear()
    _CACHE_EXPIRY["sentiment"] = 0.0
    _CACHE_EXPIRY["bias"] = 0.0


def get_cached_sentiment():
    if get_feature_for_trading_day is None:
        return None
    today = datetime.now().date()
    now = time.monotonic()
    if today not in _SENTIMENT_CACHE or now >= _CACHE_EXPIRY["sentiment"]:
        try:
            features = get_feature_for_trading_day(datetime.now())
        except Exception as error:
            logger.warning("FII/DII sentiment lookup failed: %s", error)
            features = None
        _SENTIMENT_CACHE.clear()
        _SENTIMENT_CACHE.set(today, features)
        _CACHE_EXPIRY["sentiment"] = now + _CACHE_TTL_SECONDS
    return _SENTIMENT_CACHE.get(today)


def get_cached_bias():
    if get_market_bias_report is None:
        return None
    today = datetime.now().date()
    now = time.monotonic()
    if today not in _BIAS_CACHE or now >= _CACHE_EXPIRY["bias"]:
        try:
            report = get_market_bias_report(datetime.now())
        except Exception as error:
            logger.warning("FII/DII bias report failed: %s", error)
            report = None
        _BIAS_CACHE.clear()
        _BIAS_CACHE.set(today, report)
        _CACHE_EXPIRY["bias"] = now + _CACHE_TTL_SECONDS
    return _BIAS_CACHE.get(today)


def warm() -> None:
    """Pre-populate the daily caches at startup.

    get_cached_sentiment()/get_cached_bias() compute their analytics only on
    the first cache miss, which made the first dashboard serialize pay a
    ~10s one-time cost during profiling. Warming once at startup keeps that
    off the first pipeline tick.
    """
    try:
        get_cached_sentiment()
        get_cached_bias()
    except Exception:  # noqa: BLE001 - warm-up must never block startup
        logger.debug("institutional analytics warm-up skipped", exc_info=True)
