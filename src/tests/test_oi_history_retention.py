from datetime import timedelta

import pandas as pd

from oi import oi_analysis
from storage.caches import DirtyFrameStore


def _snapshot(observed_at, strike=24500):
    return pd.DataFrame(
        [
            {
                "snapshot_time": pd.Timestamp(observed_at),
                "Symbol": "NIFTY",
                "StrikePrice": strike,
                "Expiry": "2026-08-13",
                "CE_OI": 100,
                "PE_OI": 120,
                "CE_LTP": 10.0,
                "PE_LTP": 12.0,
            }
        ]
    )


def test_live_velocity_history_is_bounded_to_recent_window(tmp_path, monkeypatch):
    log_path = tmp_path / "velocity.parquet"
    monkeypatch.setattr(oi_analysis, "_HISTORY_MEM", DirtyFrameStore())
    now = pd.Timestamp.now()

    oi_analysis.append_json_history(
        pd.concat(
            [
                _snapshot(now - timedelta(minutes=36)),
                _snapshot(now - timedelta(minutes=34), strike=24550),
            ],
            ignore_index=True,
        ),
        log_path=str(log_path),
        flush_interval_seconds=3600,
    )

    retained = oi_analysis._history_frame()
    assert len(retained) == 1
    assert retained.iloc[0]["StrikePrice"] == 24550


def test_live_store_does_not_reuse_legacy_archive_path():
    assert oi_analysis.JSON_HISTORY_LOG_PATH != oi_analysis.LEGACY_OI_HISTORY_LOG_PATH
    assert oi_analysis.JSON_HISTORY_LOG_PATH.endswith("oi_velocity_history.parquet")


def test_velocity_never_compares_different_brokers(tmp_path, monkeypatch):
    log_path = tmp_path / "velocity.parquet"
    monkeypatch.setattr(oi_analysis, "_HISTORY_MEM", DirtyFrameStore())
    old = _snapshot(pd.Timestamp.now() - timedelta(minutes=5))
    old["Provider"] = "BREEZE"
    oi_analysis.append_json_history(
        old, log_path=str(log_path), flush_interval_seconds=3600
    )
    current = pd.DataFrame([{
        "StrikePrice": 24500, "Expiry": "2026-08-13",
        "CE_OI": 500, "PE_OI": 600, "CE_LTP": 9, "PE_LTP": 13,
    }])
    result = oi_analysis.get_oi_velocity(
        current, "NIFTY", "2026-08-13", windows=(5,), lot_size=1,
        log_path=str(log_path), provider="KOTAK",
    )
    assert result.empty


def test_velocity_includes_matched_option_premium_changes(tmp_path, monkeypatch):
    log_path = tmp_path / "velocity.parquet"
    monkeypatch.setattr(oi_analysis, "_HISTORY_MEM", DirtyFrameStore())
    baseline_time = pd.Timestamp.now() - timedelta(minutes=5)
    oi_analysis.append_json_history(
        _snapshot(baseline_time),
        log_path=str(log_path),
        flush_interval_seconds=3600,
    )
    current = pd.DataFrame([{
        "StrikePrice": 24500, "Expiry": "2026-08-13",
        "CE_OI": 90, "PE_OI": 130, "CE_LTP": 12.0, "PE_LTP": 9.0,
    }])

    result = oi_analysis.get_oi_velocity(
        current, "NIFTY", "2026-08-13", windows=(5,), lot_size=1,
        log_path=str(log_path),
    )

    assert len(result) == 1
    assert result.iloc[0]["ceLTPChangePct"] == 20.0
    assert result.iloc[0]["peLTPChangePct"] == -25.0


def test_velocity_omits_premium_change_when_current_ltp_is_zero(tmp_path, monkeypatch):
    log_path = tmp_path / "velocity.parquet"
    monkeypatch.setattr(oi_analysis, "_HISTORY_MEM", DirtyFrameStore())
    baseline_time = pd.Timestamp.now() - timedelta(minutes=5)
    oi_analysis.append_json_history(
        _snapshot(baseline_time),
        log_path=str(log_path),
        flush_interval_seconds=3600,
    )
    current = pd.DataFrame([{
        "StrikePrice": 24500, "Expiry": "2026-08-13",
        "CE_OI": 100, "PE_OI": 120, "CE_LTP": 0.0, "PE_LTP": 12.0,
    }])

    result = oi_analysis.get_oi_velocity(
        current, "NIFTY", "2026-08-13", windows=(5,), lot_size=1,
        log_path=str(log_path),
    )

    assert len(result) == 1
    assert pd.isna(result.iloc[0]["ceLTPChangePct"])
    assert result.iloc[0]["peLTPChangePct"] == 0.0


def test_read_last_json_snapshot_returns_latest_symbol_tick(tmp_path, monkeypatch):
    log_path = tmp_path / "velocity.parquet"
    monkeypatch.setattr(oi_analysis, "_HISTORY_MEM", DirtyFrameStore())
    now = pd.Timestamp.now()
    older = _snapshot(now - timedelta(minutes=2), strike=24500)
    newer = _snapshot(now - timedelta(minutes=1), strike=24550)
    oi_analysis.append_json_history(
        pd.concat([older, newer], ignore_index=True),
        log_path=str(log_path), flush_interval_seconds=3600,
    )

    latest = oi_analysis.read_last_json_snapshot("NIFTY", log_path=str(log_path))
    assert latest is not None
    assert len(latest) == 1
    assert latest.iloc[0]["StrikePrice"] == 24550


def test_history_by_key_index_tracks_and_prunes_symbol_expiry_buckets(tmp_path, monkeypatch):
    log_path = tmp_path / "velocity.parquet"
    monkeypatch.setattr(oi_analysis, "_HISTORY_MEM", DirtyFrameStore())
    now = pd.Timestamp.now()
    old = _snapshot(now - timedelta(minutes=34), strike=24450)
    fresh = _snapshot(now - timedelta(minutes=5), strike=24500)
    other = _snapshot(now - timedelta(minutes=5), strike=24600)
    other["Expiry"] = "2026-08-20"
    oi_analysis.append_json_history(
        pd.concat([old, fresh, other], ignore_index=True),
        log_path=str(log_path),
        max_age_minutes=35,
        flush_interval_seconds=3600,
    )

    assert len(oi_analysis._HISTORY_BY_KEY[("NIFTY", "2026-08-13")]) == 2
    assert len(oi_analysis._HISTORY_BY_KEY[("NIFTY", "2026-08-20")]) == 1

    oi_analysis.append_json_history(
        _snapshot(now, strike=24550),
        log_path=str(log_path),
        max_age_minutes=10,
        flush_interval_seconds=3600,
    )
    bucket_strikes = [r["StrikePrice"] for r in oi_analysis._HISTORY_BY_KEY[("NIFTY", "2026-08-13")]]
    assert bucket_strikes == [24500, 24550]
    latest = oi_analysis.read_last_json_snapshot("NIFTY", log_path=str(log_path))
    assert latest is not None
    assert latest.iloc[0]["StrikePrice"] == 24550


def test_velocity_bridges_provider_when_boundary_oi_is_identical(tmp_path, monkeypatch):
    log_path = tmp_path / "velocity.parquet"
    monkeypatch.setattr(oi_analysis, "_HISTORY_MEM", DirtyFrameStore())
    now = pd.Timestamp.now()
    old = _snapshot(now - timedelta(minutes=5))
    old["Provider"] = "SMARTAPI"
    boundary_old = _snapshot(now - timedelta(minutes=1))
    boundary_old["Provider"] = "SMARTAPI"
    boundary_new = _snapshot(now - timedelta(seconds=59))
    boundary_new["Provider"] = "UPSTOX"
    oi_analysis.append_json_history(
        pd.concat([old, boundary_old, boundary_new], ignore_index=True),
        log_path=str(log_path), flush_interval_seconds=3600,
    )

    current = pd.DataFrame([{
        "StrikePrice": 24500, "Expiry": "2026-08-13",
        "CE_OI": 125, "PE_OI": 150, "CE_LTP": 9, "PE_LTP": 13,
    }])
    result = oi_analysis.get_oi_velocity(
        current, "NIFTY", "2026-08-13", windows=(5,), lot_size=1,
        log_path=str(log_path), provider="UPSTOX",
    )

    assert len(result) == 1
    assert result.iloc[0]["ceDOI"] > 0
    assert result.iloc[0]["peDOI"] > 0


def test_provider_boundary_allows_small_market_movement():
    older_rows = []
    newer_rows = []
    for offset in range(10):
        strike = 24000 + offset * 50
        older_rows.append({"StrikePrice": strike, "CE_OI": 1000 + offset * 100,
                           "PE_OI": 1200 + offset * 100})
        newer_rows.append({"StrikePrice": strike, "CE_OI": 1005 + offset * 100,
                           "PE_OI": 1195 + offset * 100})

    assert oi_analysis._oi_snapshots_match(
        pd.DataFrame(older_rows), pd.DataFrame(newer_rows)
    )


def test_provider_boundary_allows_a_wider_strike_range():
    narrower = pd.DataFrame([
        {"StrikePrice": 24500, "CE_OI": 1000, "PE_OI": 1200},
        {"StrikePrice": 24550, "CE_OI": 900, "PE_OI": 1300},
    ])
    wider = pd.concat([
        narrower,
        pd.DataFrame([
            {"StrikePrice": 24450, "CE_OI": 500, "PE_OI": 700},
            {"StrikePrice": 24600, "CE_OI": 600, "PE_OI": 800},
        ]),
    ], ignore_index=True)

    assert oi_analysis._oi_snapshots_match(narrower, wider)


def test_velocity_resets_when_provider_boundary_oi_differs(tmp_path, monkeypatch):
    log_path = tmp_path / "velocity.parquet"
    monkeypatch.setattr(oi_analysis, "_HISTORY_MEM", DirtyFrameStore())
    now = pd.Timestamp.now()
    old = _snapshot(now - timedelta(minutes=5))
    old["Provider"] = "SMARTAPI"
    boundary_old = _snapshot(now - timedelta(minutes=1))
    boundary_old["Provider"] = "SMARTAPI"
    boundary_new = _snapshot(now - timedelta(seconds=59))
    boundary_new["Provider"] = "UPSTOX"
    # Simulate a contracts-vs-underlying-quantity unit mismatch.
    boundary_new["CE_OI"] = 5000
    boundary_new["PE_OI"] = 6000
    oi_analysis.append_json_history(
        pd.concat([old, boundary_old, boundary_new], ignore_index=True),
        log_path=str(log_path), flush_interval_seconds=3600,
    )

    current = pd.DataFrame([{
        "StrikePrice": 24500, "Expiry": "2026-08-13",
        "CE_OI": 125, "PE_OI": 150, "CE_LTP": 9, "PE_LTP": 13,
    }])
    result = oi_analysis.get_oi_velocity(
        current, "NIFTY", "2026-08-13", windows=(5,), lot_size=1,
        log_path=str(log_path), provider="UPSTOX",
    )

    assert result.empty


def test_get_oi_velocity_accepts_master_lowercase_strike_schema(tmp_path, monkeypatch):
    log_path = tmp_path / "velocity.parquet"
    monkeypatch.setattr(oi_analysis, "_HISTORY_MEM", DirtyFrameStore())
    now = pd.Timestamp.now()
    old = _snapshot(now - timedelta(minutes=5))
    oi_analysis.append_json_history(old, log_path=str(log_path), flush_interval_seconds=3600)

    # Simulate er.master schema where strike is lowercase and OI is already lot-scaled.
    master = pd.DataFrame([{
        "strike": 24500, "ce_oi": 150 * 25, "pe_oi": 160 * 25, "ce_ltp": 11, "pe_ltp": 12,
    }])
    result = oi_analysis.get_oi_velocity(
        master, "NIFTY", "2026-08-13", windows=(5,), lot_size=25,
        log_path=str(log_path),
    )

    assert len(result) == 1
    assert result.iloc[0]["strike"] == 24500
    assert result.iloc[0]["ceNow"] == 150 * 25
    assert result.iloc[0]["ceDOI"] > 0
