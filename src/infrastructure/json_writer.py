"""JSON file persistence with a fast encoder and safe fallback."""
from __future__ import annotations

from collections.abc import Callable
import json
import logging
import os
import tempfile
from typing import Any


logger = logging.getLogger(__name__)

try:
    import orjson as _orjson
except ImportError:  # pragma: no cover
    _orjson = None


def write_encoded_json(out_path: str, encoded: bytes | str) -> None:
    """Atomically persist pre-encoded JSON bytes or text to ``out_path``."""
    target_dir = os.path.dirname(os.path.abspath(out_path)) or "."
    os.makedirs(target_dir, exist_ok=True)
    is_bytes = isinstance(encoded, bytes)
    fd, tmp_path = tempfile.mkstemp(
        dir=target_dir,
        prefix=".json_tmp_",
        suffix=".tmp",
    )
    try:
        with os.fdopen(fd, "wb" if is_bytes else "w", encoding=None if is_bytes else "utf-8") as output:
            output.write(encoded)
        os.replace(tmp_path, out_path)
    except BaseException:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass
        raise


def write_json(
    out_path: str,
    payload: dict,
    *,
    default: Callable[[Any], Any],
) -> None:
    encoded = encode_json(payload, default=default)
    write_encoded_json(out_path, encoded)


def encode_json(
    payload: dict,
    *,
    default: Callable[[Any], Any],
) -> bytes | str:
    """Encode a payload without performing file I/O."""
    if _orjson is not None:
        try:
            return _orjson.dumps(
                payload,
                default=default,
                option=_orjson.OPT_NON_STR_KEYS
                | getattr(_orjson, "OPT_SERIALIZE_NUMPY", 0),
            )
        except TypeError as exc:
            logger.warning(
                "orjson dump failed (%s); falling back to stdlib json",
                exc,
            )
    return json.dumps(payload, ensure_ascii=False, default=default)
