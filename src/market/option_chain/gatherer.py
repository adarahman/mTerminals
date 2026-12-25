"""Concurrent, provider-neutral option-chain market input gathering."""
from __future__ import annotations

import logging
import time
from collections.abc import Callable, Iterable
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FutureTimeoutError
from dataclasses import dataclass
from typing import Any

from .requests import MarketDataRequestPlan

logger = logging.getLogger(__name__)


@dataclass(frozen=True, slots=True)
class GatheredMarketInputs:
    chain: Any
    futures: Any
    indices: Any
    ticker_payload: Any = None
    vix: Any = None
    sensex_quote: Any = None
    public_bse_quotes: tuple[Any, ...] = ()
    stale_operations: tuple[str, ...] = ()


class ConcurrentMarketDataGatherer:
    """Fan out independent market reads using injected provider adapters."""

    def __init__(
        self,
        *,
        fetch_chain: Callable[[MarketDataRequestPlan], Any],
        fetch_futures: Callable[[MarketDataRequestPlan], Any],
        fetch_indices: Callable[[], Any],
        warm_broker_batch: Callable[[], Any] | None = None,
        fetch_ticker_payload: Callable[[], Any] | None = None,
        fetch_vix: Callable[[], Any] | None = None,
        fetch_sensex_quote: Callable[[], Any] | None = None,
        fetch_public_bse_quote: Callable[[str], Any] | None = None,
        fallback_chain: Callable[[MarketDataRequestPlan], Any] | None = None,
        public_bse_symbols: Iterable[str] = (),
        max_workers: int = 7,
        executor: ThreadPoolExecutor | None = None,
        operation_timeout_seconds: float = 15.0,
        warm_timeout_seconds: float = 1.0,
    ) -> None:
        self._fetch_chain = fetch_chain
        self._fetch_futures = fetch_futures
        self._fetch_indices = fetch_indices
        self._warm_broker_batch = warm_broker_batch
        self._fetch_ticker_payload = fetch_ticker_payload
        self._fetch_vix = fetch_vix
        self._fetch_sensex_quote = fetch_sensex_quote
        self._fetch_public_bse_quote = fetch_public_bse_quote
        self._fallback_chain = fallback_chain
        self._public_bse_symbols = tuple(public_bse_symbols)
        self._max_workers = max_workers
        # When provided, a single process-level executor is reused across
        # polls (avoids creating/joining a thread pool every tick). When None,
        # gather() falls back to a per-call executor for isolation.
        self._executor = executor
        self._operation_timeout_seconds = operation_timeout_seconds
        self._warm_timeout_seconds = warm_timeout_seconds

    def gather(
        self,
        request: MarketDataRequestPlan,
        timings: dict | None = None,
    ) -> GatheredMarketInputs:
        executor = self._executor
        own_executor = executor is None
        if own_executor:
            executor = ThreadPoolExecutor(max_workers=self._max_workers)
        operation_deadlines = {}

        def submit(key: str, operation, *args):
            submitted_at = time.monotonic()
            future = executor.submit(operation, *args)
            operation_deadlines[future] = submitted_at + self._operation_timeout_seconds
            if timings is not None:
                def _record(_f, key=key, submitted_at=submitted_at):
                    timings[key] = round(time.monotonic() - submitted_at, 4)

                future.add_done_callback(_record)
            return future

        try:
            stale_operations = []

            def result(future, operation: str):
                if future.done():
                    return future.result()
                # Each independent provider operation gets its own budget
                # from submission. A slow option-chain request must not
                # consume the time available to already-running futures or
                # index reads; those results can still complete and enrich a
                # stale-chain fallback.
                deadline = operation_deadlines.get(
                    future, time.monotonic() + self._operation_timeout_seconds
                )
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    future.cancel()
                    raise TimeoutError(
                        f"market-data operation timed out: {operation}"
                    )
                try:
                    return future.result(timeout=remaining)
                except FutureTimeoutError as exc:
                    future.cancel()
                    raise TimeoutError(
                        f"market-data operation timed out: {operation}"
                    ) from exc

            chain = submit("chain", self._fetch_chain, request)
            futures = submit("futures", self._fetch_futures, request)
            indices = submit("indices", self._fetch_indices)

            if request.broker_enabled:
                # warm_batch populates the shared batch cache (_BATCH_CACHE)
                # that the ticker/VIX/SENSEX consumers all read. Launch it
                # together with the independent chain/futures/indices fetches,
                # but do NOT start the quote consumers until the batch cache is
                # actually filled — otherwise each consumer independently
                # re-hits the broker API (cache-miss storm) instead of reading
                # the single warmed batch.
                warm = (
                    submit("warm", self._warm_broker_batch)
                    if self._warm_broker_batch is not None
                    else None
                )
                public_quotes = ()
            else:
                warm = None
                public_quotes = (
                    tuple(
                        submit(f"publicBse:{s}", self._fetch_public_bse_quote, s)
                        for s in self._public_bse_symbols
                    )
                    if self._fetch_public_bse_quote is not None
                    else ()
                )

            if warm is not None:
                # Warming only refreshes a shared cache. A slow broker REST
                # request must not consume the whole market-data deadline;
                # consumers can safely use the previous successful snapshot.
                try:
                    warm.result(timeout=self._warm_timeout_seconds)
                except FutureTimeoutError:
                    warm.cancel()
                except Exception as exc:
                    logger.warning("optional broker batch warmup failed: %s", exc)

            # Quote consumers depend on the populated batch cache; only fan
            # them out once warm_batch above has refilled it.
            ticker = vix = sensex = None
            if request.broker_enabled:
                ticker = (
                    submit("ticker", self._fetch_ticker_payload)
                    if self._fetch_ticker_payload is not None
                    else None
                )
                vix = (
                    submit("vix", self._fetch_vix)
                    if self._fetch_vix is not None
                    else None
                )
                sensex = (
                    submit("sensex", self._fetch_sensex_quote)
                    if self._fetch_sensex_quote is not None
                    else None
                )

            try:
                chain_value = result(chain, "chain")
            except TimeoutError:
                chain_value = (
                    self._fallback_chain(request)
                    if self._fallback_chain is not None
                    else None
                )
                if chain_value is None:
                    raise
                stale_operations.append("chain")

            # Futures only affect price-source selection and enrichment. They
            # must not hold up a ready option chain (especially on a symbol
            # switch); when unavailable this pass can safely use the chain's
            # underlying price and retry futures on the next poll.
            try:
                futures_value = result(futures, "futures")
            except TimeoutError:
                futures_value = None
                stale_operations.append("futures")
            except Exception as exc:
                logger.warning(
                    "futures fetch failed for %s (%s); continuing without futures",
                    request.symbol,
                    exc,
                )
                futures_value = None
                stale_operations.append("futures")

            return GatheredMarketInputs(
                chain=chain_value,
                futures=futures_value,
                indices=result(indices, "indices"),
                ticker_payload=result(ticker, "ticker") if ticker is not None else None,
                vix=result(vix, "vix") if vix is not None else None,
                sensex_quote=result(sensex, "sensex") if sensex is not None else None,
                public_bse_quotes=tuple(
                    result(f, f"publicBse:{symbol}")
                    for symbol, f in zip(self._public_bse_symbols, public_quotes)
                ),
                stale_operations=tuple(stale_operations),
            )
        finally:
            if own_executor:
                executor.shutdown(wait=False, cancel_futures=True)
