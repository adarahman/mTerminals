import json

import pytest

from infrastructure.json_writer import encode_json, write_encoded_json, write_json


def test_encode_json_has_no_file_side_effect(tmp_path):
    target = tmp_path / "payload.json"

    encoded = encode_json({"value": 7}, default=str)

    assert not target.exists()
    assert json.loads(encoded) == {"value": 7}


def test_write_json_persists_encoded_payload_once(tmp_path):
    target = tmp_path / "payload.json"

    write_json(str(target), {"value": 7}, default=str)

    assert json.loads(target.read_text()) == {"value": 7}


def test_json_writer_persists_payload_with_custom_default(tmp_path):
    output = tmp_path / "dashboard.json"

    write_json(
        str(output),
        {"values": {1, 2}},
        default=lambda value: sorted(value) if isinstance(value, set) else value,
    )

    assert json.loads(output.read_text()) == {"values": [1, 2]}


def test_write_encoded_json_is_atomic_and_cleans_up_temp_files(tmp_path):
    target = tmp_path / "nested" / "payload.json"

    write_encoded_json(str(target), b'{"ok":true}')

    assert json.loads(target.read_text()) == {"ok": True}
    assert [p.name for p in target.parent.iterdir()] == ["payload.json"]


def test_write_encoded_json_preserves_target_on_error(tmp_path, monkeypatch):
    target = tmp_path / "payload.json"
    target.write_text('{"previous":1}', encoding="utf-8")

    def fail_replace(_src, _dst):
        raise OSError("disk full")

    monkeypatch.setattr("infrastructure.json_writer.os.replace", fail_replace)

    with pytest.raises(OSError, match="disk full"):
        write_encoded_json(str(target), b'{"next":2}')

    assert json.loads(target.read_text()) == {"previous": 1}
    assert [p.name for p in tmp_path.iterdir()] == ["payload.json"]
