"""Shared weighted-evidence aggregation for equity and commodity decisions."""

from __future__ import annotations

from collections.abc import Mapping


# Intraday directional baseline weights across active evidence factors.
# Heuristic allocation: PCR, engine bias and capital flow share 51% of the
# baseline. Futures receive 30% and intraday OI velocity 15%. Active weights
# are renormalized after expiry and availability checks.
DECISION_EVIDENCE_WEIGHTS = {
    "futures": 0.30,
    "pcr": 0.24,
    "engine_bias": 0.20,
    "oi_velocity": 0.15,
    "capital_flow": 0.07,
    "max_pain": 0.04,
}

OVERSOLD_SUPPORT_WEIGHT = 0.08
OVERSOLD_SUPPORT_KEY = "oversold_oi_support"

DECISION_EVIDENCE_LABELS = {
    "oi_velocity": "OI velocity",
    "futures": "Futures positioning",
    "pcr": "PCR positioning",
    "capital_flow": "Capital flow",
    "engine_bias": "Combined market bias",
    "max_pain": "Max-pain gravity",
    "oversold_oi_support": "Oversold + OI Support",
}

DECISION_EVIDENCE_RATIONALE = {
    "futures": "Price and open-interest positioning provide a directional cross-check.",
    "pcr": "Put/call positioning gives broader context, adjusted for option buying when available.",
    "engine_bias": "Nearby strikes smooth the combined market view across the ATM basket.",
    "oi_velocity": "Recent changes in nearby open interest help identify shifts in positioning.",
    "capital_flow": "Premium-weighted positioning adds context on the size of the flow.",
    "max_pain": "Expiry-related price attraction is considered only within two days of expiry.",
    "oversold_oi_support": "RSI and put-wall positioning provide a situational support check.",
}


def aggregate_evidence(
    *,
    weights: Mapping[str, float],
    scores: Mapping[str, float],
    availability: Mapping[str, bool],
    labels: Mapping[str, str],
    base_weights: Mapping[str, float] | None = None,
    normalize: bool = True,
    conflict_weight_threshold: float = 0.20,
) -> dict:
    """Apply normalized weighted-composite, coverage, and conflict rules.

    Context-only factors (weight <= 0) are excluded from the active weight pool
    so they never dilute directional scores or reduce evidence coverage. When
    optional/absent factors reduce ``available_weight``, remaining active
    weights normalize to sum to 100% so ``composite`` stays comparable in
    ``[-1, +1]`` and missingness is penalized once in ``compute_confidence`` via
    ``evidenceCoverage`` rather than twice.
    """
    contributors = []
    composite = 0.0
    active_total_weight = 0.0
    available_weight = 0.0
    positive = 0
    negative = 0
    positive_weight = 0.0
    negative_weight = 0.0
    missing = []
    baseline_map = base_weights if base_weights is not None else weights

    for key, raw_weight in weights.items():
        weight = max(0.0, float(raw_weight))
        available = bool(availability.get(key, False))
        if weight > 0.0:
            active_total_weight += weight
            if available:
                available_weight += weight
        if not available and weight > 0.0:
            missing.append(key)

    norm_denom = available_weight if (normalize and available_weight > 0.0) else 1.0
    effective_weights: dict[str, float] = {}

    for key, raw_weight in weights.items():
        weight = max(0.0, float(raw_weight))
        base_weight = max(0.0, float(baseline_map.get(key, weight)))
        available = bool(availability.get(key, False))
        score = float(scores.get(key, 0.0))

        if available and weight > 0.0:
            effective_weight = weight / norm_denom
            composite += score * effective_weight
            if score > 0.15:
                positive += 1
                positive_weight += effective_weight
            elif score < -0.15:
                negative += 1
                negative_weight += effective_weight
            contribution = round(score * effective_weight, 5)
        else:
            effective_weight = 0.0
            contribution = 0.0 if (available and weight == 0.0) else None

        effective_weights[key] = effective_weight
        contributors.append({
            "key": key,
            "label": labels.get(key, key),
            "rationale": DECISION_EVIDENCE_RATIONALE.get(key, ""),
            "available": available,
            "baseWeight": round(base_weight * 100, 1),
            "weight": round(effective_weight * 100, 1),
            "score": round(score, 3) if available else None,
            # Keep enough precision for small contributors (for example a
            # 0.002 OI velocity score). Rounding to three decimals made
            # changing inputs appear permanently zero.
            "weightedContribution": contribution,
        })

    # Reconcile display weight rounding across active contributors so
    # displayed percentages always sum cleanly to 100.0% when normalized.
    active_entries = [
        (idx, effective_weights[c["key"]] * 1000.0)
        for idx, c in enumerate(contributors)
        if effective_weights.get(c["key"], 0.0) > 0.0
    ]
    if normalize and active_entries:
        floors = {idx: int(tenths + 1e-9) for idx, tenths in active_entries}
        remainder = max(0, 1000 - sum(floors.values()))
        ranked = sorted(
            active_entries,
            key=lambda item: (item[1] - floors[item[0]]),
            reverse=True,
        )
        for idx, _ in ranked[:remainder]:
            floors[idx] += 1
        for idx, tenths in floors.items():
            contributors[idx]["weight"] = round(tenths / 10.0, 1)

    composite = max(-1.0, min(1.0, composite))
    coverage = (
        round((available_weight / active_total_weight) * 100)
        if active_total_weight > 0.0
        else 0
    )

    return {
        "composite": composite,
        "conflict": (
            positive_weight >= conflict_weight_threshold
            and negative_weight >= conflict_weight_threshold
        ),
        "evidenceCoverage": coverage,
        "missingInputs": missing,
        "positiveContributors": positive,
        "negativeContributors": negative,
        "contributors": contributors,
    }
