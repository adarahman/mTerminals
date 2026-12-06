"""Option-chain market row payload builders."""
from __future__ import annotations

import logging

from .common import integer, nullable_rounded_number, rounded_number


logger = logging.getLogger(__name__)


def _nullable_int(value):
    if value is None:
        return None
    try:
        import pandas as pd

        if pd.isna(value):
            return None
    except Exception:
        pass
    return integer(value)


def _side_depth(row, side: str, bid_px, bid_qty, ask_px, ask_qty) -> dict:
    buy_raw = row.get(f"{side}_DepthBuy")
    sell_raw = row.get(f"{side}_DepthSell")
    buy = buy_raw if isinstance(buy_raw, list) else []
    sell = sell_raw if isinstance(sell_raw, list) else []
    if not buy and (bid_px is not None or (bid_qty is not None and bid_qty > 0)):
        buy = [{"price": bid_px, "qty": bid_qty or 0, "orders": None}]
    if not sell and (ask_px is not None or (ask_qty is not None and ask_qty > 0)):
        sell = [{"price": ask_px, "qty": ask_qty or 0, "orders": None}]
    return {"buy": buy, "sell": sell}

_BID_ASK_QTY_COLUMNS = (
    "CE_BidQty", "CE_AskQty", "PE_BidQty", "PE_AskQty",
    "CE_BuyQty", "CE_SellQty", "PE_BuyQty", "PE_SellQty",
)
_quantity_warning_emitted = False


def build_bid_ask_map(frame) -> dict[int, dict]:
    global _quantity_warning_emitted
    if not _quantity_warning_emitted:
        missing = [column for column in _BID_ASK_QTY_COLUMNS if column not in frame.columns]
        if missing:
            logger.warning(
                "bid/ask quantity columns missing: %s; exporting zero values",
                missing,
            )
        _quantity_warning_emitted = True

    result = {}
    for row in frame.to_dict("records"):
        strike = integer(row.get("StrikePrice", 0))
        if strike <= 0:
            continue
        ce_bid = nullable_rounded_number(row.get("CE_BidPrice"), 2)
        ce_ask = nullable_rounded_number(row.get("CE_AskPrice"), 2)
        pe_bid = nullable_rounded_number(row.get("PE_BidPrice"), 2)
        pe_ask = nullable_rounded_number(row.get("PE_AskPrice"), 2)
        ce_bid_qty = _nullable_int(row.get("CE_BidQty"))
        ce_ask_qty = _nullable_int(row.get("CE_AskQty"))
        pe_bid_qty = _nullable_int(row.get("PE_BidQty"))
        pe_ask_qty = _nullable_int(row.get("PE_AskQty"))
        ce_change = nullable_rounded_number(row.get("CE_Change"), 2)
        pe_change = nullable_rounded_number(row.get("PE_Change"), 2)
        result[strike] = {
            "ceBid": ce_bid,
            "ceAsk": ce_ask,
            "peBid": pe_bid,
            "peAsk": pe_ask,
            "ceChg": ce_change if ce_change is not None else 0.0,
            "ceChgAvailable": ce_change is not None,
            "peChg": pe_change if pe_change is not None else 0.0,
            "peChgAvailable": pe_change is not None,
            "ceBidQty": ce_bid_qty,
            "ceAskQty": ce_ask_qty,
            "peBidQty": pe_bid_qty,
            "peAskQty": pe_ask_qty,
            "ceTotalBidQty": _nullable_int(row.get("CE_BuyQty")),
            "ceTotalAskQty": _nullable_int(row.get("CE_SellQty")),
            "peTotalBidQty": _nullable_int(row.get("PE_BuyQty")),
            "peTotalAskQty": _nullable_int(row.get("PE_SellQty")),
            "ceDepth": _side_depth(row, "CE", ce_bid, ce_bid_qty, ce_ask, ce_ask_qty),
            "peDepth": _side_depth(row, "PE", pe_bid, pe_bid_qty, pe_ask, pe_ask_qty),
        }
    return result


def build_capital_map(frame) -> dict[int, dict]:
    if frame is None or getattr(frame, "empty", True):
        return {}
    return {
        integer(row["strike"]): row
        for row in frame.to_dict("records")
    }


def build_chain_rows(master, atm_strike, bid_ask_map, capital_map=None) -> list[dict]:
    capital_map = capital_map or {}
    rows = []
    for source in master.to_dict("records"):
        strike = integer(source["strike"])
        depth = bid_ask_map.get(strike, {})
        capital = capital_map.get(strike, {})
        row = {
            "strike": strike,
            "atm": strike == atm_strike,
            "atmStrike": atm_strike,
            "ceLTP": rounded_number(source.get("ce_ltp", 0), 2),
            "ceBid": depth.get("ceBid"),
            "ceAsk": depth.get("ceAsk"),
            "ceChg": depth.get("ceChg", 0.0),
            "ceChgAvailable": depth.get("ceChgAvailable", depth.get("ceChg") is not None),
            "ceBidQty": depth.get("ceBidQty"),
            "ceAskQty": depth.get("ceAskQty"),
            "ceTotalBidQty": depth.get("ceTotalBidQty"),
            "ceTotalAskQty": depth.get("ceTotalAskQty"),
            "ceDepth": depth.get("ceDepth") or {"buy": [], "sell": []},
            "ceOI": integer(source.get("ce_oi", 0)),
            "ceChgOI": integer(source.get("ce_oi_chg", 0)),
            "ceVol": integer(source.get("ce_volume", 0)),
            "ceIV": nullable_rounded_number(source.get("ce_iv"), 2),
            "ceSignal": str(source.get("ce_signal", "")),
            "peLTP": rounded_number(source.get("pe_ltp", 0), 2),
            "peBid": depth.get("peBid"),
            "peAsk": depth.get("peAsk"),
            "peChg": depth.get("peChg", 0.0),
            "peChgAvailable": depth.get("peChgAvailable", depth.get("peChg") is not None),
            "peBidQty": depth.get("peBidQty"),
            "peAskQty": depth.get("peAskQty"),
            "peTotalBidQty": depth.get("peTotalBidQty"),
            "peTotalAskQty": depth.get("peTotalAskQty"),
            "peDepth": depth.get("peDepth") or {"buy": [], "sell": []},
            "peOI": integer(source.get("pe_oi", 0)),
            "peChgOI": integer(source.get("pe_oi_chg", 0)),
            "peVol": integer(source.get("pe_volume", 0)),
            "peIV": nullable_rounded_number(source.get("pe_iv"), 2),
            "peSignal": str(source.get("pe_signal", "")),
        }
        for prefix, key in (
            ("cePremiumLocked", "ce_premium_locked"),
            ("pePremiumLocked", "pe_premium_locked"),
            ("ceNotionalExposure", "ce_notional_exposure"),
            ("peNotionalExposure", "pe_notional_exposure"),
            ("ceCapitalFlow", "ce_capital_flow"),
            ("peCapitalFlow", "pe_capital_flow"),
            ("cePremiumTurnover", "ce_premium_turnover"),
            ("pePremiumTurnover", "pe_premium_turnover"),
            ("ceDeltaExposure", "ce_delta_exposure"),
            ("peDeltaExposure", "pe_delta_exposure"),
            ("ceGammaExposure", "ce_gamma_exposure"),
            ("peGammaExposure", "pe_gamma_exposure"),
        ):
            row[prefix] = nullable_rounded_number(capital.get(key), 2)
        row["footprintScore"] = nullable_rounded_number(
            capital.get("footprint_score"), 1
        )
        row["footprintFactors"] = {
            name: nullable_rounded_number(capital.get(key), 1)
            for name, key in (
                ("capitalActivity", "footprint_pct_capital_activity"),
                ("oiChangeActivity", "footprint_pct_oi_change_activity"),
                ("turnoverActivity", "footprint_pct_turnover_activity"),
                ("gammaActivity", "footprint_pct_gamma_activity"),
                ("deltaActivity", "footprint_pct_delta_activity"),
                ("writingActivity", "footprint_pct_writing_activity"),
            )
        }
        rows.append(row)
    return rows
