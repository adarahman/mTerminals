import builtins
import inspect
import symtable

# Runtime composition and payload capture use this canonical module directly;
# this test protects its global-name resolution contract.
import application.dashboard.serializer as serializer


def test_export_dashboard_referenced_globals_are_resolved():
    """Catch imports removed while names remain in the live export function."""
    source = inspect.getsource(serializer.export_dashboard_json)
    function_table = symtable.symtable(source, "dashboard_serializer", "exec").get_children()[0]
    unresolved = {
        symbol.get_name()
        for symbol in function_table.get_symbols()
        if symbol.is_referenced()
        and symbol.is_global()
        and symbol.get_name() not in serializer.__dict__
        and not hasattr(builtins, symbol.get_name())
    }
    assert unresolved == set()


def test_export_dashboard_json_encodes_once_for_disk_and_skips_when_out_path_none(
    tmp_path, monkeypatch
):
    import pandas as pd

    encode_calls = []
    write_calls = []

    def fake_encode(payload, *, default):
        encode_calls.append(payload)
        return b'{"ok":true}'

    def fake_write(out_path, encoded):
        write_calls.append((out_path, encoded))

    monkeypatch.setattr(serializer, "encode_json", fake_encode)
    monkeypatch.setattr(serializer, "write_encoded_json", fake_write)
    monkeypatch.setattr(serializer, "_build_bid_ask_map", lambda _df: {})
    monkeypatch.setattr(serializer, "_build_capital_map", lambda _df: {})
    monkeypatch.setattr(serializer, "compute_footprint_score", lambda _df: None)
    monkeypatch.setattr(serializer, "_build_chain_rows", lambda *_a, **_kw: [])
    monkeypatch.setattr(serializer, "_compute_vol_changes", lambda *_a, **_kw: {})
    monkeypatch.setattr(serializer, "enrich_virtual_oi", lambda *_a, **_kw: None)
    monkeypatch.setattr(serializer, "_greeks_rows_from_table", lambda *_a, **_kw: [])
    monkeypatch.setattr(serializer, "_record_oi_snapshot", lambda *_a, **_kw: None)
    monkeypatch.setattr(serializer, "build_oi_velocity", lambda *_a, **_kw: [{"rows": []}, {"rows": []}, {"rows": []}])
    monkeypatch.setattr(serializer, "_build_signals", lambda *_a, **_kw: [])
    monkeypatch.setattr(serializer, "_build_strategies", lambda *_a, **_kw: [])
    monkeypatch.setattr(serializer, "_build_risk", lambda *_a, **_kw: {})
    monkeypatch.setattr(serializer, "_get_cached_fii_dii_sentiment", lambda: {})
    monkeypatch.setattr(serializer, "_get_cached_fii_dii_bias", lambda: {})
    monkeypatch.setattr(serializer, "_get_symbol_display_name", lambda s: s)
    monkeypatch.setattr(serializer, "_active_data_source", lambda: "NSE_BSE")
    monkeypatch.setattr(serializer, "_data_sources_payload", lambda _s: [])
    monkeypatch.setattr(serializer, "_get_fno_symbols", lambda: {})
    monkeypatch.setattr(serializer, "apply_expiry_context", lambda *_a, **_kw: None)

    df_clean = pd.DataFrame(columns=["StrikePrice"])
    master = pd.DataFrame(columns=["strike"])
    ctx = {"spot": 25000.0, "atm": 25000}

    timings_disk = {"_pipelineStartedAt": 0.0}
    target = str(tmp_path / "out.json")
    serializer.export_dashboard_json(
        df_clean,
        master,
        ctx,
        "NIFTY",
        "01-Dec-2026",
        3,
        out_path=target,
        pipeline_timings=timings_disk,
    )
    assert len(encode_calls) == 1
    assert write_calls == [(target, b'{"ok":true}')]
    assert "serialization" in timings_disk
    assert "total" in timings_disk

    encode_calls.clear()
    write_calls.clear()
    timings_mem = {"_pipelineStartedAt": 0.0}
    serializer.export_dashboard_json(
        df_clean,
        master,
        ctx,
        "NIFTY",
        "01-Dec-2026",
        3,
        out_path=None,
        pipeline_timings=timings_mem,
    )
    assert encode_calls == []
    assert write_calls == []
    assert timings_mem["serialization"] == 0.0
    assert "total" in timings_mem
