import pandas as pd

from analytics.commodity_option_analysis import analyze_commodity_option_chain
from oi.chain_metrics import (
    compute_max_pain,
    compute_max_pain_details,
    compute_max_pain_details_from_oi,
    compute_max_pain_from_oi,
)


def test_max_pain_reduces_to_classic_oi_when_premiums_absent():
    strikes = [24000, 24100, 24200]
    ce_oi = {24000: 100, 24100: 300, 24200: 500}
    pe_oi = {24000: 400, 24100: 200, 24200: 50}
    # At 24000: PE loss = 200*100 + 50*200 = 30000
    # At 24100: CE loss = 100*100 = 10000, PE loss = 50*100 = 5000 -> 15000 (lowest)
    # At 24200: CE loss = 100*200 + 300*100 = 50000
    details = compute_max_pain_details_from_oi(strikes, ce_oi, pe_oi)
    assert details["strike"] == 24100
    assert details["premium_adjusted"] is False
    assert details["total_worthless"] == 0.0
    assert compute_max_pain_from_oi(strikes, ce_oi, pe_oi) == 24100


def test_max_pain_deducts_premium_above_and_below_breakevens():
    # Classic OI-only picks 24100 (loss=200*100 + 0 = 20000 vs 24000 loss=300*100 = 30000).
    # When 24100 PE carries a large 120 premium, at S=24000 net put pain is max(0, 100-120)=0,
    # whereas 24000 CE has small 10 premium -> at S=24100 net call pain is 200*(100-10)=18000,
    # shifting Max Pain to 24000.
    strikes = [24000, 24100]
    ce_oi = {24000: 200, 24100: 50}
    pe_oi = {24000: 50, 24100: 300}
    assert compute_max_pain_from_oi(strikes, ce_oi, pe_oi) == 24100

    ce_ltp = {24000: 10.0, 24100: 5.0}
    pe_ltp = {24000: 5.0, 24100: 120.0}
    details = compute_max_pain_details_from_oi(
        strikes, ce_oi, pe_oi, ce_ltp=ce_ltp, pe_ltp=pe_ltp
    )
    assert details["strike"] == 24000
    assert details["premium_adjusted"] is True
    # Above/at 24000 calls expire worth zero: 200*10 + 50*5 = 2250
    assert details["ce_worthless_above"] == 2250.0
    # Below/at 24000 puts expire worth zero: 50*5 = 250
    assert details["pe_worthless_below"] == 250.0
    assert details["total_worthless"] == 2500.0


def test_compute_max_pain_dataframe_reads_ce_pe_ltp():
    df = pd.DataFrame([
        {"StrikePrice": 24000, "CE_OI": 200, "PE_OI": 50, "CE_LTP": 10.0, "PE_LTP": 5.0},
        {"StrikePrice": 24100, "CE_OI": 50, "PE_OI": 300, "CE_LTP": 5.0, "PE_LTP": 120.0},
    ])
    details = compute_max_pain_details(df)
    assert details["strike"] == 24000
    assert details["ce_worthless_above"] == 2250.0
    assert details["pe_worthless_below"] == 250.0
    assert compute_max_pain(df) == 24000


def test_commodity_analysis_exposes_max_pain_worthless_details():
    chain = {
        "spot": 6000,
        "future_change_pct": 0.4,
        "rows": [
            {"type": "CE", "strike": 6000, "oi": 100, "ltp": 60.0, "volume": 10},
            {"type": "PE", "strike": 6000, "oi": 150, "ltp": 50.0, "volume": 20},
            {"type": "CE", "strike": 6100, "oi": 80, "ltp": 25.0, "volume": 5},
            {"type": "PE", "strike": 5900, "oi": 90, "ltp": 20.0, "volume": 8},
        ],
    }
    res = analyze_commodity_option_chain(chain)
    mp = res["visible_window_max_pain_details"]
    assert mp is not None
    assert mp["strike"] == res["visible_window_max_pain"]
    assert mp["premiumAdjusted"] is True
    assert mp["ceWorthlessAbove"] > 0
    assert mp["peWorthlessBelow"] > 0
    assert mp["totalWorthless"] == mp["ceWorthlessAbove"] + mp["peWorthlessBelow"]
