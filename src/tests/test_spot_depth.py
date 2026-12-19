from brokers.smartapi import client


def test_equity_depth_uses_cash_token_and_full_quote(monkeypatch):
    monkeypatch.setattr(client, "_find_equity_token",
                        lambda symbol: {"token": "123", "tradingsymbol": "PNB-EQ"})
    calls = []

    def quotes(exchange, pairs, mode):
        calls.append((exchange, pairs, mode))
        return {"123": {"ltp": 100, "depth": {
            "buy": [{"price": 99.9, "quantity": 20}],
            "sell": [{"price": 100.1, "quantity": 30}],
        }}}

    monkeypatch.setattr(client, "get_batch_quotes_by_token", quotes)
    result = client.get_equity_depth("PNB")
    assert calls == [("NSE", [("PNB-EQ", "123")], "FULL")]
    assert result["depth"]["bidPrice"] == 99.9
    assert result["depth"]["askPrice"] == 100.1


def test_unknown_equity_has_no_depth(monkeypatch):
    monkeypatch.setattr(client, "_find_equity_token", lambda symbol: None)
    assert client.get_equity_depth("UNKNOWN") is None
