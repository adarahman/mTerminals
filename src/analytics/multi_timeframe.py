"""Descriptive technical indicators calculated from OHLCV candles."""
from datetime import datetime
from math import isfinite
from zoneinfo import ZoneInfo

IST = ZoneInfo("Asia/Kolkata")


def calendar_bars(rows, period):
    """Aggregate daily bars by Indian calendar week, month or year."""
    groups = {}
    for row in sorted(rows, key=lambda r: r.get("t", 0)):
        dt = datetime.fromtimestamp(row["t"] / 1000, IST)
        if period == "1w":
            key = dt.isocalendar()[:2]
        elif period == "1mo":
            key = (dt.year, dt.month)
        elif period == "1y":
            key = (dt.year,)
        else:
            raise ValueError("Unsupported calendar period")
        if key not in groups:
            groups[key] = dict(row)
        else:
            bar = groups[key]
            bar["h"] = max(bar["h"], row["h"])
            bar["l"] = min(bar["l"], row["l"])
            bar["c"] = row["c"]
            bar["v"] = (bar.get("v") or 0) + (row.get("v") or 0)
    return list(groups.values())


def _sma(values, period):
    if len(values) < period:
        return None
    return sum(values[-period:]) / period


def _ema(values, period):
    if len(values) < period:
        return None
    result = sum(values[:period]) / period
    alpha = 2 / (period + 1)
    for value in values[period:]:
        result += alpha * (value - result)
    return result


def _ema_series(values, period):
    if len(values) < period:
        return []
    result = sum(values[:period]) / period
    out = [result]
    alpha = 2 / (period + 1)
    for value in values[period:]:
        result += alpha * (value - result)
        out.append(result)
    return out


def _rsi_series(closes, period=14):
    if len(closes) < period + 1:
        return []
    changes = [b - a for a, b in zip(closes, closes[1:])]
    gain = sum(max(x, 0) for x in changes[:period]) / period
    loss = sum(max(-x, 0) for x in changes[:period]) / period
    out = [100 - 100 / (1 + gain / loss) if loss else (100.0 if gain else 50.0)]
    for change in changes[period:]:
        gain = (gain * (period - 1) + max(change, 0)) / period
        loss = (loss * (period - 1) + max(-change, 0)) / period
        out.append(100 - 100 / (1 + gain / loss) if loss else (100.0 if gain else 50.0))
    return out


def _summary_from_counts(buy, neutral, sell):
    total = buy + neutral + sell
    if total == 0:
        return {"label": "Unavailable", "buy": 0, "neutral": 0, "sell": 0, "score": 0.0}
    score = (buy - sell) / total
    if score >= 0.55:
        label = "Strong Buy"
    elif score >= 0.15:
        label = "Buy"
    elif score > -0.15:
        label = "Neutral"
    elif score > -0.55:
        label = "Sell"
    else:
        label = "Strong Sell"
    return {
        "label": label,
        "buy": buy,
        "neutral": neutral,
        "sell": sell,
        "score": round(score, 4),
    }


def _count_votes(actions):
    buy = neutral = sell = 0
    for action in actions:
        if action in ("Buy", "Strong Buy"):
            buy += 1
        elif action in ("Sell", "Strong Sell"):
            sell += 1
        elif action in ("Neutral", "Overbought", "Oversold"):
            neutral += 1
    return buy, neutral, sell


def _round_opt(value, digits=4):
    if value is None or not isfinite(value):
        return None
    return round(float(value), digits)


def _compute_pivots(bars):
    if len(bars) < 2:
        return None
    # Use the previous completed bar so levels stay stable within the current session.
    o, h, l, c = bars[-2]
    rng = h - l
    if rng < 0:
        return None

    cp = (h + l + c) / 3
    classic = {
        "s3": _round_opt(l - 2 * (h - cp), 2),
        "s2": _round_opt(cp - rng, 2),
        "s1": _round_opt(2 * cp - h, 2),
        "pivot": _round_opt(cp, 2),
        "r1": _round_opt(2 * cp - l, 2),
        "r2": _round_opt(cp + rng, 2),
        "r3": _round_opt(h + 2 * (cp - l), 2),
    }
    fibonacci = {
        "s3": _round_opt(cp - 1.000 * rng, 2),
        "s2": _round_opt(cp - 0.618 * rng, 2),
        "s1": _round_opt(cp - 0.382 * rng, 2),
        "pivot": _round_opt(cp, 2),
        "r1": _round_opt(cp + 0.382 * rng, 2),
        "r2": _round_opt(cp + 0.618 * rng, 2),
        "r3": _round_opt(cp + 1.000 * rng, 2),
    }
    camarilla = {
        "s3": _round_opt(c - rng * 1.1 / 4, 2),
        "s2": _round_opt(c - rng * 1.1 / 6, 2),
        "s1": _round_opt(c - rng * 1.1 / 12, 2),
        "pivot": _round_opt(cp, 2),
        "r1": _round_opt(c + rng * 1.1 / 12, 2),
        "r2": _round_opt(c + rng * 1.1 / 6, 2),
        "r3": _round_opt(c + rng * 1.1 / 4, 2),
    }
    wp = (h + l + 2 * c) / 4
    woodie = {
        "s3": _round_opt(l - 2 * (h - wp), 2),
        "s2": _round_opt(wp - rng, 2),
        "s1": _round_opt(2 * wp - h, 2),
        "pivot": _round_opt(wp, 2),
        "r1": _round_opt(2 * wp - l, 2),
        "r2": _round_opt(wp + rng, 2),
        "r3": _round_opt(h + 2 * (wp - l), 2),
    }
    if c < o:
        x = h + 2 * l + c
    elif c > o:
        x = 2 * h + l + c
    else:
        x = h + l + 2 * c
    dp = x / 4
    demark = {
        "s3": None,
        "s2": None,
        "s1": _round_opt(x / 2 - h, 2),
        "pivot": _round_opt(dp, 2),
        "r1": _round_opt(x / 2 - l, 2),
        "r2": None,
        "r3": None,
    }
    return {
        "classic": classic,
        "fibonacci": fibonacci,
        "camarilla": camarilla,
        "woodie": woodie,
        "demark": demark,
    }


def _compute_indicators(bars, closes):
    indicators = []
    rsi_series = _rsi_series(closes, 14)

    # 1. RSI(14)
    if rsi_series:
        rsi = rsi_series[-1]
        if rsi < 30:
            action, tone = "Oversold", "buy"
        elif rsi > 70:
            action, tone = "Overbought", "sell"
        elif rsi >= 52:
            action, tone = "Buy", "buy"
        elif rsi <= 48:
            action, tone = "Sell", "sell"
        else:
            action, tone = "Neutral", "neutral"
        indicators.append({"name": "RSI(14)", "value": _round_opt(rsi, 2), "action": action, "tone": tone})

    # 2. STOCH(9,6)
    if len(bars) >= 14:
        raw_k = []
        for i in range(8, len(bars)):
            win = bars[i - 8:i + 1]
            hh = max(b[1] for b in win)
            ll = min(b[2] for b in win)
            raw_k.append(50.0 if hh == ll else (bars[i][3] - ll) / (hh - ll) * 100.0)
        if len(raw_k) >= 6:
            smooth_k = [sum(raw_k[i - 5:i + 1]) / 6 for i in range(5, len(raw_k))]
            k = smooth_k[-1]
            if k < 20:
                action, tone = "Oversold", "buy"
            elif k > 80:
                action, tone = "Overbought", "sell"
            elif k >= 55:
                action, tone = "Buy", "buy"
            elif k <= 45:
                action, tone = "Sell", "sell"
            else:
                action, tone = "Neutral", "neutral"
            indicators.append({"name": "STOCH(9,6)", "value": _round_opt(k, 2), "action": action, "tone": tone})

    # 3. STOCHRSI(14)
    if len(rsi_series) >= 14:
        win = rsi_series[-14:]
        hh, ll = max(win), min(win)
        srsi = 50.0 if hh == ll else (rsi_series[-1] - ll) / (hh - ll) * 100.0
        if srsi < 20:
            action, tone = "Oversold", "buy"
        elif srsi > 80:
            action, tone = "Overbought", "sell"
        elif srsi >= 55:
            action, tone = "Buy", "buy"
        elif srsi <= 45:
            action, tone = "Sell", "sell"
        else:
            action, tone = "Neutral", "neutral"
        indicators.append({"name": "STOCHRSI(14)", "value": _round_opt(srsi, 2), "action": action, "tone": tone})

    # 4. MACD(12,26)
    ema12 = _ema_series(closes, 12)
    ema26 = _ema_series(closes, 26)
    if ema26:
        offset = len(ema12) - len(ema26)
        macd_series = [ema12[i + offset] - ema26[i] for i in range(len(ema26))]
        macd_val = macd_series[-1]
        sig_val = _ema(macd_series, 9)
        if sig_val is not None:
            action = "Buy" if macd_val > sig_val else ("Sell" if macd_val < sig_val else "Neutral")
        else:
            action = "Buy" if macd_val > 0 else ("Sell" if macd_val < 0 else "Neutral")
        tone = "buy" if action == "Buy" else ("sell" if action == "Sell" else "neutral")
        indicators.append({"name": "MACD(12,26)", "value": _round_opt(macd_val, 2), "action": action, "tone": tone})

    # 5. ADX(14)
    if len(bars) >= 29:
        tr_list, plus_dm, minus_dm = [], [], []
        for i in range(1, len(bars)):
            up = bars[i][1] - bars[i - 1][1]
            dn = bars[i - 1][2] - bars[i][2]
            plus_dm.append(up if up > dn and up > 0 else 0.0)
            minus_dm.append(dn if dn > up and dn > 0 else 0.0)
            tr_list.append(max(
                bars[i][1] - bars[i][2],
                abs(bars[i][1] - bars[i - 1][3]),
                abs(bars[i][2] - bars[i - 1][3]),
            ))
        tr14 = sum(tr_list[:14])
        p14 = sum(plus_dm[:14])
        m14 = sum(minus_dm[:14])
        dx_list = []
        last_di_plus = last_di_minus = 0.0
        for i in range(14, len(tr_list)):
            tr14 = tr14 - (tr14 / 14) + tr_list[i]
            p14 = p14 - (p14 / 14) + plus_dm[i]
            m14 = m14 - (m14 / 14) + minus_dm[i]
            di_p = (100.0 * p14 / tr14) if tr14 else 0.0
            di_m = (100.0 * m14 / tr14) if tr14 else 0.0
            last_di_plus, last_di_minus = di_p, di_m
            denom = di_p + di_m
            dx_list.append(100.0 * abs(di_p - di_m) / denom if denom else 0.0)
        if len(dx_list) >= 14:
            adx = sum(dx_list[:14]) / 14
            for dx in dx_list[14:]:
                adx = (adx * 13 + dx) / 14
            if adx >= 20:
                action = "Buy" if last_di_plus > last_di_minus else "Sell"
            else:
                action = "Neutral"
            tone = "buy" if action == "Buy" else ("sell" if action == "Sell" else "neutral")
            indicators.append({"name": "ADX(14)", "value": _round_opt(adx, 2), "action": action, "tone": tone})

    # 6. Williams %R(14)
    if len(bars) >= 14:
        win = bars[-14:]
        hh = max(b[1] for b in win)
        ll = min(b[2] for b in win)
        wr = -50.0 if hh == ll else (hh - closes[-1]) / (hh - ll) * -100.0
        if wr <= -80:
            action, tone = "Oversold", "buy"
        elif wr >= -20:
            action, tone = "Overbought", "sell"
        elif wr > -50:
            action, tone = "Buy", "buy"
        elif wr < -50:
            action, tone = "Sell", "sell"
        else:
            action, tone = "Neutral", "neutral"
        indicators.append({"name": "Williams %R(14)", "value": _round_opt(wr, 2), "action": action, "tone": tone})

    # 7. CCI(14)
    if len(bars) >= 14:
        tps = [(b[1] + b[2] + b[3]) / 3 for b in bars[-14:]]
        tp_sma = sum(tps) / 14
        md = sum(abs(x - tp_sma) for x in tps) / 14
        cci = 0.0 if md == 0 else (tps[-1] - tp_sma) / (0.015 * md)
        if cci > 50:
            action, tone = "Buy", "buy"
        elif cci < -50:
            action, tone = "Sell", "sell"
        else:
            action, tone = "Neutral", "neutral"
        indicators.append({"name": "CCI(14)", "value": _round_opt(cci, 2), "action": action, "tone": tone})

    # 8. ATR(14)
    if len(bars) >= 15:
        ranges = [
            max(bars[i][1] - bars[i][2], abs(bars[i][1] - closes[i - 1]), abs(bars[i][2] - closes[i - 1]))
            for i in range(1, len(bars))
        ]
        atr = sum(ranges[:14]) / 14
        atr_vals = [atr]
        for value in ranges[14:]:
            atr = (atr * 13 + value) / 14
            atr_vals.append(atr)
        avg_atr = sum(atr_vals[-20:]) / len(atr_vals[-20:])
        vol_label = "High Volatility" if atr > avg_atr * 1.15 else "Less Volatility"
        indicators.append({"name": "ATR(14)", "value": _round_opt(atr, 2), "action": vol_label, "tone": "neutral"})

    # 9. Highs/Lows(14)
    if len(bars) >= 14:
        win = bars[-14:]
        mid = (max(b[1] for b in win) + min(b[2] for b in win)) / 2
        hl_diff = closes[-1] - mid
        if hl_diff > 0:
            action, tone = "Buy", "buy"
        elif hl_diff < 0:
            action, tone = "Sell", "sell"
        else:
            action, tone = "Neutral", "neutral"
        indicators.append({"name": "Highs/Lows(14)", "value": _round_opt(hl_diff, 2), "action": action, "tone": tone})

    # 10. Ultimate Oscillator(7,14,28)
    if len(bars) >= 29:
        bps, trs = [], []
        for i in range(1, len(bars)):
            prev_c = closes[i - 1]
            bps.append(closes[i] - min(bars[i][2], prev_c))
            trs.append(max(bars[i][1], prev_c) - min(bars[i][2], prev_c))
        s7, s14, s28 = sum(trs[-7:]), sum(trs[-14:]), sum(trs[-28:])
        if s7 > 0 and s14 > 0 and s28 > 0:
            avg7 = sum(bps[-7:]) / s7
            avg14 = sum(bps[-14:]) / s14
            avg28 = sum(bps[-28:]) / s28
            uo = 100.0 * (4 * avg7 + 2 * avg14 + avg28) / 7
            if uo >= 52:
                action, tone = "Buy", "buy"
            elif uo <= 48:
                action, tone = "Sell", "sell"
            else:
                action, tone = "Neutral", "neutral"
            indicators.append({"name": "Ultimate Oscillator", "value": _round_opt(uo, 2), "action": action, "tone": tone})

    # 11. ROC(10)
    if len(closes) >= 11 and closes[-11] != 0:
        roc = (closes[-1] - closes[-11]) / closes[-11] * 100.0
        if roc > 0:
            action, tone = "Buy", "buy"
        elif roc < 0:
            action, tone = "Sell", "sell"
        else:
            action, tone = "Neutral", "neutral"
        indicators.append({"name": "ROC(10)", "value": _round_opt(roc, 3), "action": action, "tone": tone})

    # 12. Bull/Bear Power(13)
    ema13 = _ema(closes, 13)
    if ema13 is not None:
        bbp = (bars[-1][1] - ema13) + (bars[-1][2] - ema13)
        if bbp > 0:
            action, tone = "Buy", "buy"
        elif bbp < 0:
            action, tone = "Sell", "sell"
        else:
            action, tone = "Neutral", "neutral"
        indicators.append({"name": "Bull/Bear Power(13)", "value": _round_opt(bbp, 2), "action": action, "tone": tone})

    return indicators


def _compute_moving_averages(closes):
    last_close = closes[-1]
    rows = []
    votes = []
    for period in (5, 10, 20, 50, 100, 200):
        sma = _sma(closes, period)
        ema = _ema(closes, period)
        if sma is None and ema is None:
            continue
        sma_action = None
        ema_action = None
        if sma is not None:
            sma_action = "Buy" if last_close > sma else ("Sell" if last_close < sma else "Neutral")
            votes.append(sma_action)
        if ema is not None:
            ema_action = "Buy" if last_close > ema else ("Sell" if last_close < ema else "Neutral")
            votes.append(ema_action)
        rows.append({
            "name": f"MA{period}",
            "period": period,
            "sma": _round_opt(sma, 2),
            "smaAction": sma_action,
            "ema": _round_opt(ema, 2),
            "emaAction": ema_action,
        })
    return rows, votes


def analyze(rows):
    """Return indicator values with explicit minimum-history requirements."""
    clean = {}
    for row in rows:
        try:
            t = int(row["t"])
            o, h, l, c = (float(row[k]) for k in ("o", "h", "l", "c"))
            if t > 0 and all(isfinite(x) for x in (o, h, l, c)) and h >= l:
                clean[t] = (o, h, l, c)
        except (KeyError, TypeError, ValueError, OverflowError):
            continue
    bars = [clean[t] for t in sorted(clean)]
    closes = [bar[3] for bar in bars]
    result = {"count": len(bars), "trend": "Unavailable", "asOf": max(clean) if clean else None}
    if not closes:
        return result
    fast, slow = _ema(closes, 20), _ema(closes, 50)
    result.update(close=closes[-1], ema20=fast, ema50=slow, ema200=_ema(closes, 200))
    if fast is not None and slow is not None:
        result["trend"] = "Bullish" if closes[-1] > fast > slow else (
            "Bearish" if closes[-1] < fast < slow else "Mixed"
        )
    if len(closes) >= 15:
        rsi_series = _rsi_series(closes, 14)
        if rsi_series:
            result["rsi14"] = rsi_series[-1]
        ranges = [max(bars[i][1] - bars[i][2], abs(bars[i][1] - closes[i - 1]),
                      abs(bars[i][2] - closes[i - 1])) for i in range(1, len(bars))]
        atr = sum(ranges[:14]) / 14
        for value in ranges[14:]:
            atr = (atr * 13 + value) / 14
        result["atr14"] = atr
    if len(bars) >= 20:
        result["support20"] = min(b[2] for b in bars[-20:])
        result["resistance20"] = max(b[1] for b in bars[-20:])

    indicators = _compute_indicators(bars, closes)
    moving_averages, ma_votes = _compute_moving_averages(closes)
    ma_b, ma_n, ma_s = _count_votes(ma_votes)
    # Count Oversold as Buy and Overbought as Sell for summary consensus.
    ind_summary_votes = []
    for item in indicators:
        if item["name"] == "ATR(14)":
            continue
        if item["tone"] == "buy":
            ind_summary_votes.append("Buy")
        elif item["tone"] == "sell":
            ind_summary_votes.append("Sell")
        else:
            ind_summary_votes.append("Neutral")
    ind_b, ind_n, ind_s = _count_votes(ind_summary_votes)
    result["indicators"] = indicators
    result["movingAverages"] = moving_averages
    result["pivots"] = _compute_pivots(bars)
    result["summary"] = {
        "indicators": _summary_from_counts(ind_b, ind_n, ind_s),
        "movingAverages": _summary_from_counts(ma_b, ma_n, ma_s),
        "overall": _summary_from_counts(ind_b + ma_b, ind_n + ma_n, ind_s + ma_s),
    }
    return result
