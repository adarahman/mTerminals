"""Greeks-table dashboard row construction."""

from .common import integer, nullable_rounded_number


def _strike_value(value, *, integer_strikes: bool):
    if integer_strikes:
        return integer(value)
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return 0
    return int(parsed) if parsed.is_integer() else parsed


def build_greeks_rows(
    greeks_table,
    *,
    gamma_decimals: int = 4,
    iv_scale: float = 1.0,
    integer_strikes: bool = True,
):
    if greeks_table is None or getattr(greeks_table, "empty", True):
        return []
    rows = []
    for row in greeks_table.to_dict("records"):
        iv_raw = row.get("iv")
        iv_val = iv_raw * iv_scale if iv_raw is not None and iv_scale != 1.0 else iv_raw
        rows.append(
            {
                "strike": _strike_value(
                    row.get("Strike", row.get("strike", 0)),
                    integer_strikes=integer_strikes,
                ),
                "iv": nullable_rounded_number(iv_val, 2),
                "cDelta": nullable_rounded_number(row.get("cDelta"), 4),
                "cGamma": nullable_rounded_number(row.get("cGamma"), gamma_decimals),
                "cTheta": nullable_rounded_number(row.get("cTheta"), 4),
                "cVega": nullable_rounded_number(row.get("cVega"), 4),
                "pDelta": nullable_rounded_number(row.get("pDelta"), 4),
                "pGamma": nullable_rounded_number(row.get("pGamma"), gamma_decimals),
                "pTheta": nullable_rounded_number(row.get("pTheta"), 4),
                "pVega": nullable_rounded_number(row.get("pVega"), 4),
                "netGEX": nullable_rounded_number(row.get("netGEX"), 4),
                "netVEX": nullable_rounded_number(row.get("netVEX"), 4),
                "netCEX": nullable_rounded_number(row.get("netCEX"), 4),
            }
        )
    return rows
