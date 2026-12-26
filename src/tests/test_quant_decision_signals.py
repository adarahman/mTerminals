"""Unit tests for advisory-only quant ActiveSignals in decision_engine."""

from core.domain import DecisionResult
from decision.decision_engine import emit_quant_advisory_signals


def test_emit_quant_advisory_signals_without_mutating_bias_or_confidence():
    out = DecisionResult()
    out.bias = "BULLISH"
    out.confidence = 68

    emit_quant_advisory_signals(
        out,
        {
            "expirySttRisk": {
                "available": True,
                "lastHourActive": True,
                "liquidationWave": True,
                "severity": "critical",
                "summary": "0DTE final-hour STT trap active",
            },
            "marginCascade": {
                "available": True,
                "active": True,
                "summary": "Margin cascade alert — CE unwinding with VIX +4.2%",
            },
            "impliedDistribution": {
                "available": True,
                "isBimodal": True,
                "modes": [{"strike": 23600}, {"strike": 24400}],
            },
            "microstructure": {
                "available": True,
                "liquidityPull": {
                    "active": True,
                    "summary": "Call asks pulled (-55%) while Put bids thickened (+60%).",
                },
            },
            "vixStraddle": {
                "available": True,
                "ivToVixRatio": 1.35,
                "regime": "Rich vs VIX",
                "straddleImpliedIv": 20.2,
                "vix": 15.0,
            },
            "dispersion": {
                "available": True,
                "regime": "Stocks Rich (Dispersion Pin)",
                "summary": "Weighted stock IV 22.0% vs index IV 14.0%.",
            },
            "flowToxicity": {
                "available": True,
                "vpin": 0.82,
                "toxicityRegime": "High Toxicity",
            },
            "surfacePca": {
                "available": True,
                "regimeShift": True,
                "dominantFactor": "Level",
            },
            "marginReliefWings": {
                "available": True,
                "active": True,
                "summary": "Probable SPAN margin-relief wing buying",
            },
            "varSwapStrip": {
                "available": True,
                "active": True,
                "summary": "Uniform OTM wing build",
            },
            "staticArbitrage": {
                "available": True,
                "status": "Arbitrage Flag",
                "butterflyCount": 1,
                "calendarCount": 0,
            },
            "physicalSettlement": {
                "available": True,
                "active": True,
                "severity": "critical",
                "summary": "Physical settlement imminent for RELIANCE",
            },
        },
    )

    assert out.bias == "BULLISH"
    assert out.confidence == 68
    ids = {sig.signal_id for sig in out.active_signals}
    assert ids == {
        "expiry:stt-trap",
        "risk:margin-cascade",
        "vol:rnd-bimodal",
        "flow:liquidity-pull",
        "vol:vix-straddle",
        "vol:dispersion",
        "flow:vpin-high",
        "vol:pca-shift",
        "risk:margin-relief-wings",
        "flow:varswap-strip",
        "vol:surface-arb",
        "expiry:physical-settlement",
    }


def test_emit_quant_advisory_signals_stays_quiet_when_normal():
    out = DecisionResult()
    emit_quant_advisory_signals(
        out,
        {
            "expirySttRisk": {"available": True, "lastHourActive": False, "liquidationWave": False},
            "marginCascade": {"available": True, "active": False},
            "impliedDistribution": {"available": True, "isBimodal": False},
            "microstructure": {"available": True, "liquidityPull": {"active": False}},
            "vixStraddle": {"available": True, "ivToVixRatio": 1.02, "regime": "Aligned"},
            "dispersion": {"available": True, "regime": "Normal Dispersion"},
        },
    )
    assert out.active_signals == []
