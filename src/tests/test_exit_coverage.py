from risk.exit_coverage import protective_exit_coverage


def _position(**overrides):
    return {
        "symbol": "NIFTY26JUL25000CE",
        "product": "CARRYFORWARD",
        "qty": 100,
        **overrides,
    }


def _stop(**overrides):
    return {
        "tradingsymbol": "NIFTY26JUL25000CE",
        "producttype": "NRML",
        "transactiontype": "SELL",
        "orderstatus": "trigger pending",
        "ordertype": "STOPLOSS_MARKET",
        "quantity": "100",
        "filledshares": "0",
        "unfilledshares": "100",
        **overrides,
    }


def test_exit_coverage_counts_matching_active_stop_quantity():
    result = protective_exit_coverage(_position(), [_stop()], order_book_available=True)
    assert result == {"status": "covered", "protected_qty": 100, "unprotected_qty": 0}


def test_exit_coverage_reports_partial_quantity():
    result = protective_exit_coverage(
        _position(), [_stop(quantity="40", unfilledshares="40")],
        order_book_available=True,
    )
    assert result == {"status": "partial", "protected_qty": 40, "unprotected_qty": 60}


def test_exit_coverage_ignores_wrong_side_product_and_non_stop_orders():
    orders = [
        _stop(transactiontype="BUY"),
        _stop(producttype="INTRADAY"),
        _stop(ordertype="MARKET"),
    ]
    result = protective_exit_coverage(_position(), orders, order_book_available=True)
    assert result == {"status": "unprotected", "protected_qty": 0, "unprotected_qty": 100}


def test_exit_coverage_is_unverified_when_order_book_is_unavailable():
    result = protective_exit_coverage(_position(), None, order_book_available=False)
    assert result == {"status": "unverified", "protected_qty": None, "unprotected_qty": None}
