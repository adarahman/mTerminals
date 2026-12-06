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


def test_export_dashboard_json_computes_footprint_score_at_most_once(monkeypatch):
    import pandas as pd

    footprint_calls = []

    def counting_footprint(df):
        footprint_calls.append(len(df))
        out = df.copy()
        out["footprint_score"] = 50.0
        return out

    monkeypatch.setattr(serializer, "compute_footprint_score", counting_footprint)
    monkeypatch.setattr(serializer, "rank_footprint_strikes", lambda *_a, **_kw: [])
    monkeypatch.setattr(serializer, "compute_capital_concentration", lambda *_a, **_kw: {})
    monkeypatch.setattr(serializer, "compute_chain_metrics", lambda *_a, **_kw: {})
    monkeypatch.setattr(serializer, "compute_smart_money_summary", lambda *_a, **_kw: {})
    monkeypatch.setattr(serializer, "classify_capital_vs_futures", lambda *_a, **_kw: {})
    monkeypatch.setattr(serializer, "compute_capital_confirmation", lambda *_a, **_kw: {})
    monkeypatch.setattr(serializer, "detect_futures_options_divergence", lambda *_a, **_kw: {})
    monkeypatch.setattr(serializer, "_build_bid_ask_map", lambda _df: {})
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

    cap_df = pd.DataFrame([{"strike": 25000, "ce_volume": 10, "pe_volume": 10, "ce_oi": 100, "pe_oi": 100}])
    serializer.export_dashboard_json(
        pd.DataFrame(columns=["StrikePrice"]),
        pd.DataFrame(columns=["strike"]),
        {"spot": 25000.0, "atm": 25000, "capital_metrics": cap_df},
        "NIFTY",
        "01-Dec-2026",
        3,
        out_path=None,
    )
    assert footprint_calls == [1]


def test_compute_chain_metrics_runs_once_across_engine_serializer_and_decision(monkeypatch):
    import pandas as pd
    import decision.decision_engine as dec_mod
    import decision.engine as engine_mod
    import oi.capital_metrics as cap_mod

    chain_metric_calls = []
    real_compute_chain_metrics = cap_mod.compute_chain_metrics

    def counting_chain_metrics(df, spot=None):
        chain_metric_calls.append(spot)
        return real_compute_chain_metrics(df, spot=spot)

    monkeypatch.setattr(engine_mod, "compute_chain_metrics", counting_chain_metrics)
    monkeypatch.setattr(serializer, "compute_chain_metrics", counting_chain_metrics)
    monkeypatch.setattr(dec_mod, "compute_chain_metrics", counting_chain_metrics)
    monkeypatch.setattr(serializer, "_get_cached_fii_dii_sentiment", lambda: {})
    monkeypatch.setattr(serializer, "_get_cached_fii_dii_bias", lambda: {})
    monkeypatch.setattr(serializer, "_get_symbol_display_name", lambda s: s)
    monkeypatch.setattr(serializer, "_active_data_source", lambda: "NSE_BSE")
    monkeypatch.setattr(serializer, "_data_sources_payload", lambda _s: [])
    monkeypatch.setattr(serializer, "_get_fno_symbols", lambda: {})
    monkeypatch.setattr(serializer, "apply_expiry_context", lambda *_a, **_kw: None)

    df = pd.DataFrame([
        {"StrikePrice": 24900.0, "Expiry": "01-Dec-2026", "Spot": 25000.0,
         "CE_OI": 1000, "CE_ChgOI": 10, "CE_Volume": 50, "CE_LTP": 150.0, "CE_Change": 5.0, "CE_IV": 14.0,
         "PE_OI": 3000, "PE_ChgOI": 20, "PE_Volume": 60, "PE_LTP": 30.0, "PE_Change": -2.0, "PE_IV": 14.0},
        {"StrikePrice": 25000.0, "Expiry": "01-Dec-2026", "Spot": 25000.0,
         "CE_OI": 2000, "CE_ChgOI": 15, "CE_Volume": 70, "CE_LTP": 90.0, "CE_Change": 1.0, "CE_IV": 14.0,
         "PE_OI": 2000, "PE_ChgOI": 15, "PE_Volume": 70, "PE_LTP": 85.0, "PE_Change": -1.0, "PE_IV": 14.0},
        {"StrikePrice": 25100.0, "Expiry": "01-Dec-2026", "Spot": 25000.0,
         "CE_OI": 3000, "CE_ChgOI": 25, "CE_Volume": 80, "CE_LTP": 35.0, "CE_Change": -3.0, "CE_IV": 14.0,
         "PE_OI": 1000, "PE_ChgOI": 5, "PE_Volume": 40, "PE_LTP": 145.0, "PE_Change": 4.0, "PE_IV": 14.0},
    ])
    er = engine_mod.build_engine_result(df, df, None, None, None, "NIFTY", "01-Dec-2026", dte=3, lot_size=65)
    payload = serializer.export_dashboard_json(
        df, er.master, er.to_ctx_dict(), "NIFTY", "01-Dec-2026", 3,
        engine_result=er, out_path=None, use_virtual_oi=False,
    )
    assert "decision" in payload
    assert chain_metric_calls == [25000.0]
