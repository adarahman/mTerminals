"""Shared statutory and brokerage charge schedule constants."""

from __future__ import annotations

# Standard NSE/SEBI/government schedule for NSE F&O options (Budget 2026 STT revision).
NSE_OPTIONS_CHARGE_RATES: dict[str, float] = {
    "sttSellRate": 0.0015,        # STT: 0.15% of premium turnover, SELL side only
    "exchangeTxnRate": 0.0003503, # NSE transaction charge: 0.03503% of premium, both sides
    "sebiFeeRate": 0.000001,      # SEBI turnover fee: ₹10/crore = 0.0001%, both sides
    "stampDutyRate": 0.00003,     # Stamp duty: 0.003% of premium, BUY side only
    "gstRate": 0.18,              # GST: 18% on (exchange txn + SEBI + brokerage)
    "brokeragePerOrder": 20.0,    # Flat ₹20/order brokerage
}
