#!/usr/bin/env python3
"""Lightweight local control server for the mTerminals analytics backend.

Run this small supervisor instead of starting ``python -m main`` directly.
The dashboard stays available while the market backend is stopped.
"""

from __future__ import annotations

import argparse
import atexit
import http.client
import json
import mimetypes
import os
import re
import select
import signal
import shutil
import secrets
import socket
import subprocess
import sys
import threading
import urllib.error
from urllib.parse import urlsplit
import urllib.request
import webbrowser
from datetime import datetime
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


PROJECT_ROOT = Path(__file__).resolve().parent.parent
SYMBOL_RE = re.compile(r"^[A-Z0-9][A-Z0-9 .&_-]{0,63}$")
LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})
LAUNCHER_GET_PATHS = frozenset({"/api/status", "/api/log-tail", "/api/mobile/status"})
LAUNCHER_POST_PATHS = frozenset({
    "/api/start",
    "/api/stop",
    "/api/credentials",
    "/api/mobile/start",
    "/api/mobile/stop",
})
WEBSOCKET_PROXY_PATHS = frozenset({"/ws", "/bridge", "/dashboard-relay"})
DATA_PROVIDERS = {"SMARTAPI", "UPSTOX", "KITE", "SHOONYA", "BREEZE", "KOTAK", "PAYTM", "GROWW", "NSE_BSE"}
BROKER_CREDENTIALS = {
    "SMARTAPI": (("SMARTAPI_KEY", "API key"), ("SMARTAPI_CLIENT_CODE", "Client code"), ("SMARTAPI_PIN", "PIN"), ("SMARTAPI_TOTP_SECRET", "TOTP secret")),
    "UPSTOX": (("UPSTOX_ACCESS_TOKEN", "Daily access token"),),
    "KITE": (("KITE_API_KEY", "API key"), ("KITE_ACCESS_TOKEN", "Daily access token")),
    "SHOONYA": (("SHOONYA_USER_ID", "User ID"), ("SHOONYA_PASSWORD", "Password"), ("SHOONYA_TOTP_SECRET", "TOTP secret"), ("SHOONYA_VENDOR_CODE", "Vendor code"), ("SHOONYA_API_SECRET", "API secret"), ("SHOONYA_ACCESS_TOKEN", "OAuth access token (optional)")),
    "BREEZE": (("BREEZE_API_KEY", "API key"), ("BREEZE_API_SECRET", "API secret"), ("BREEZE_API_SESSION", "Daily API session")),
    "KOTAK": (("KOTAK_CONSUMER_KEY", "Consumer key"), ("KOTAK_MOBILE", "Mobile number"), ("KOTAK_UCC", "UCC"), ("KOTAK_TOTP_SECRET", "TOTP secret"), ("KOTAK_MPIN", "MPIN")),
    "PAYTM": (("PAYTM_API_KEY", "API key"), ("PAYTM_ACCESS_TOKEN", "Daily access token")),
    "GROWW": (
        ("GROWW_API_KEY", "API key"),
        ("GROWW_API_SECRET", "API secret"),
        ("GROWW_TOTP_SECRET", "TOTP secret (optional)"),
        ("GROWW_ACCESS_TOKEN", "Daily access token (optional)"),
    ),
    "NSE_BSE": (),
}
_ENV_LOCK = threading.RLock()


def _env_path() -> Path:
    """Match the backend's .env precedence."""
    source_env = PROJECT_ROOT / "src" / ".env"
    return source_env if source_env.is_file() else PROJECT_ROOT / ".env"


def update_env(values: dict[str, str]) -> None:
    """Update selected keys without exposing or disturbing other .env entries."""
    with _ENV_LOCK:
        path = _env_path()
        lines = path.read_text(encoding="utf-8").splitlines() if path.exists() else []
        pending: dict[str, str] = {}
        for key, value in values.items():
            value = str(value).strip()
            if not value:
                continue
            if "\n" in value or "\r" in value:
                raise ValueError(f"{key} cannot contain a new line.")
            if not re.fullmatch(r"[A-Za-z0-9_./:+-]+", value):
                value = "'" + value.replace("\\", "\\\\").replace("'", "\\'") + "'"
            pending[key] = value
        updated: list[str] = []
        found: set[str] = set()
        for line in lines:
            match = re.match(r"^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=", line)
            key = match.group(1) if match else None
            if key in pending:
                updated.append(f"{key}={pending[key]}")
                found.add(key)
            else:
                updated.append(line)
        additions = [(key, value) for key, value in pending.items() if key not in found]
        if additions and updated and updated[-1]:
            updated.append("")
        updated.extend(f"{key}={value}" for key, value in additions)
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = path.with_name(f".{path.name}.{secrets.token_hex(8)}.tmp")
        try:
            temporary.write_text("\n".join(updated) + "\n", encoding="utf-8")
            os.chmod(temporary, 0o600)
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)


def _read_env_map() -> dict[str, str]:
    """Read key presence safely without exposing secret values to clients."""
    path = _env_path()
    if not path.is_file():
        return {}
    result: dict[str, str] = {}
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        match = re.match(r"^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=(.*)$", line)
        if not match:
            continue
        key, raw = match.group(1), match.group(2).strip()
        if (raw.startswith("'") and raw.endswith("'")) or (raw.startswith('"') and raw.endswith('"')):
            raw = raw[1:-1]
        result[key] = raw.strip()
    return result


def all_credential_presence() -> dict[str, dict[str, bool]]:
    env_map = _read_env_map()
    return {
        broker: {key: bool(env_map.get(key)) for key, _label in fields}
        for broker, fields in BROKER_CREDENTIALS.items()
    }


def active_env_broker(fallback: str = "SMARTAPI") -> str:
    env_map = _read_env_map()
    candidate = (env_map.get("MARKET_DATA_PROVIDER") or env_map.get("LIVE_FEED_PROVIDER") or fallback).strip().upper()
    return candidate if candidate in DATA_PROVIDERS else fallback


def _safe_frontend_file(url_path: str) -> Path | None:
    """Resolve a read-only static asset path strictly inside frontend/."""
    frontend_root = (PROJECT_ROOT / "frontend").resolve()
    rel = urlsplit(url_path).path.lstrip("/")
    if not rel or ".." in Path(rel).parts:
        return None
    candidate = (frontend_root / rel).resolve()
    try:
        candidate.relative_to(frontend_root)
    except ValueError:
        return None
    return candidate if candidate.is_file() else None


class BackendSupervisor:
    def __init__(self, *, backend_port: int = 5500, control_port: int = 5400) -> None:
        self.backend_port = backend_port
        self.control_port = control_port
        self.backend_url = f"http://127.0.0.1:{backend_port}"
        self.process: subprocess.Popen | None = None
        self.log_handle = None
        self.last_error = ""
        self.last_broker = active_env_broker("SMARTAPI")
        self._ready_reported = False
        self._lock = threading.RLock()

    def _health_state(self) -> tuple[bool, bool, str]:
        """Return (ready, degraded, reason) by inspecting /health."""
        if not self.running:
            return False, False, ""
        try:
            with urllib.request.urlopen(f"{self.backend_url}/health", timeout=0.5) as response:
                return response.status == HTTPStatus.OK, False, ""
        except urllib.error.HTTPError as exc:
            if exc.code == HTTPStatus.SERVICE_UNAVAILABLE:
                try:
                    payload = json.loads(exc.read() or b"{}")
                except Exception:
                    return False, False, ""
                if (
                    isinstance(payload, dict)
                    and payload.get("service") == "mterminals"
                    and isinstance(payload.get("http"), dict)
                    and payload["http"].get("status") == "ok"
                ):
                    reasons = payload.get("reasons")
                    reason = (
                        "; ".join(str(r) for r in reasons if str(r).strip())
                        if isinstance(reasons, list)
                        else ""
                    )
                    return True, True, reason or "Backend is live but degraded."
            return False, False, ""
        except Exception:
            return False, False, ""

    @property
    def running(self) -> bool:
        return self.process is not None and self.process.poll() is None

    def status(self) -> dict:
        with self._lock:
            if self.process is not None and self.process.poll() is not None:
                code = self.process.returncode
                if not self.last_error:
                    detail = f" with status {code}" if code else ""
                    self.last_error = f"Backend exited{detail}. Check runtime/control_backend.log."
                    print(f"[control] {self.last_error}", flush=True)
                self._close_log()
            ready, degraded, health_reason = self._health_state()
            if ready and not self._ready_reported:
                label = "degraded" if degraded else "ready"
                print(f"[control] Backend {label}; opening the dashboard.", flush=True)
                self._ready_reported = True
            return {
                "running": self.running,
                "ready": ready,
                "degraded": degraded,
                "healthReason": health_reason,
                "pid": self.process.pid if self.running else None,
                "broker": active_env_broker(self.last_broker),
                "brokers": BROKER_CREDENTIALS,
                "configured": all_credential_presence(),
                "dashboardUrl": (
                    f"http://127.0.0.1:{self.control_port}/dist/Dashboard/DashboardPro.html"
                ),
                "error": self.last_error,
            }

    def _validate_broker_credentials(
        self, broker: str | None, credentials: dict | None
    ) -> tuple[str, dict]:
        resolved = (broker or self.last_broker).strip().upper()
        if resolved not in DATA_PROVIDERS:
            raise ValueError("Select a valid market-data broker.")
        creds = credentials or {}
        if not isinstance(creds, dict):
            raise ValueError("Broker credentials must be valid fields.")
        allowed_keys = {key for key, _label in BROKER_CREDENTIALS[resolved]}
        if set(creds) - allowed_keys:
            raise ValueError("Unexpected broker credential field.")
        return resolved, creds

    def save_credentials(self, broker: str | None = None, credentials: dict | None = None) -> dict:
        broker, credentials = self._validate_broker_credentials(broker, credentials)
        non_empty = {key: value for key, value in credentials.items() if str(value).strip()}
        if not non_empty:
            raise ValueError("Enter at least one credential value to save.")
        with self._lock:
            self.last_broker = broker
            env_updates = {"MARKET_DATA_PROVIDER": broker, "LIVE_FEED_PROVIDER": broker}
            env_updates.update(non_empty)
            update_env(env_updates)
            return self.status()

    def log_tail(self) -> list[str]:
        log_path = PROJECT_ROOT / "runtime" / "control_backend.log"
        try:
            with log_path.open("rb") as log_file:
                log_file.seek(0, os.SEEK_END)
                size = log_file.tell()
                offset = max(0, size - 65_536)
                log_file.seek(offset)
                content = log_file.read()
        except FileNotFoundError:
            return []

        if offset:
            first_line_end = content.find(b"\n")
            content = content[first_line_end + 1:] if first_line_end >= 0 else b""
        return content.decode("utf-8", errors="replace").splitlines()[-80:]

    def start(self, symbol: str, expiry_iso: str = "", broker: str | None = None, credentials: dict | None = None) -> dict:
        symbol = (symbol or "").strip().upper()
        if not SYMBOL_RE.fullmatch(symbol):
            raise ValueError("Enter a valid symbol.")
        broker, credentials = self._validate_broker_credentials(broker, credentials)
        expiry = ""
        if expiry_iso:
            try:
                expiry = datetime.strptime(expiry_iso, "%Y-%m-%d").strftime("%d-%b-%Y")
            except ValueError as exc:
                raise ValueError("Expiry must be a valid date.") from exc

        with self._lock:
            if self.running:
                return self.status()
            try:
                with socket.create_connection(("127.0.0.1", self.backend_port), timeout=0.25):
                    raise ValueError(
                        f"Port {self.backend_port} is already in use. Stop the existing service first."
                    )
            except ValueError:
                raise
            except Exception:
                pass
            self.last_error = ""
            self.last_broker = broker
            self._ready_reported = False
            print(
                "[control] Backend starting; dashboard will connect automatically when ready.",
                flush=True,
            )
            env_updates = {"MARKET_DATA_PROVIDER": broker, "LIVE_FEED_PROVIDER": broker}
            env_updates.update({key: value for key, value in credentials.items() if value})
            update_env(env_updates)
            log_path = PROJECT_ROOT / "runtime" / "control_backend.log"
            log_path.parent.mkdir(parents=True, exist_ok=True)
            self.log_handle = log_path.open("a", encoding="utf-8")
            command = [
                sys.executable, "-m", "main", "--host", "127.0.0.1",
                "--http-port", str(self.backend_port), "--symbol", symbol,
            ]
            if expiry:
                command.extend(["--expiry", expiry])
            environment = os.environ.copy()
            environment["MARKET_DATA_PROVIDER"] = broker
            environment["LIVE_FEED_PROVIDER"] = broker
            existing_origins = [
                o.strip() for o in environment.get("ALLOWED_ORIGINS", "").split(",") if o.strip()
            ]
            for origin in (
                f"http://127.0.0.1:{self.control_port}",
                f"http://localhost:{self.control_port}",
            ):
                if origin not in existing_origins:
                    existing_origins.append(origin)
            environment["ALLOWED_ORIGINS"] = ",".join(existing_origins)
            src_path = str(PROJECT_ROOT / "src")
            environment["PYTHONPATH"] = src_path + os.pathsep + environment.get("PYTHONPATH", "")
            try:
                self.process = subprocess.Popen(
                    command,
                    cwd=PROJECT_ROOT,
                    env=environment,
                    stdout=self.log_handle,
                    stderr=subprocess.STDOUT,
                    start_new_session=True,
                )
            except OSError as exc:
                self._close_log()
                self.last_error = f"Could not start backend: {exc}"
                print(f"[control] {self.last_error}", flush=True)
            return self.status()

    def stop(self) -> dict:
        with self._lock:
            process = self.process
            if process is not None and process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=5)
            self._close_log()
            self.process = None
            self.last_error = ""
            return self.status()

    def _close_log(self) -> None:
        if self.log_handle is not None:
            self.log_handle.close()
            self.log_handle = None


class MobileSupervisor:
    """Own the Expo process group so its child server exits with the launcher."""

    def __init__(self, *, backend_port: int = 5500, host: str | None = None) -> None:
        self.process: subprocess.Popen | None = None
        self.mode = "expo"
        self.last_error = ""
        self.lock = threading.RLock()
        self.backend_port = backend_port
        self.host = host

    def connection_environment(self, mode: str) -> dict[str, str]:
        from dotenv import dotenv_values

        values = dotenv_values(_env_path())
        token = values.get("MTERMINALS_MOBILE_TOKEN") or secrets.token_urlsafe(32)
        update_env({"MTERMINALS_MOBILE_WS_ENABLED": "true", "MTERMINALS_MOBILE_TOKEN": token})
        host = self.host
        if not host and mode in {"web", "ios"}:
            host = "127.0.0.1"
        if not host:
            try:
                # Routing lookup only: UDP connect sends no packets.
                with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
                    probe.connect(("192.0.2.1", 9))
                    host = probe.getsockname()[0]
            except OSError as exc:
                raise ValueError("Cannot find the computer's network address. Use --mobile-host with its Wi-Fi IP.") from exc
        if ":" in host and not host.startswith("["):
            host = f"[{host}]"
        environment = os.environ.copy()
        # Keep the credential out of the WebSocket URL: URLs are commonly
        # copied into diagnostics and access logs. The client sends it in the
        # first WebSocket frame before receiving any market data.
        environment["EXPO_PUBLIC_MTERMINALS_WS"] = (
            f"ws://{host}:{self.backend_port}/mobile-ws"
        )
        environment["EXPO_PUBLIC_MTERMINALS_TOKEN"] = token
        return environment

    def status(self) -> dict:
        running = self.process is not None and self.process.poll() is None
        error = self.last_error
        if self.process is not None and not running:
            error = error or "Mobile server exited. Check the terminal output."
        return {"running": running, "mode": self.mode, "error": error}

    def start(self, mode: str, port: int) -> None:
        if mode not in {"expo", "web", "android", "ios"}:
            raise ValueError("Select a valid mobile mode.")
        if self.status()["running"]:
            return
        self.stop()
        self.mode = mode
        self.last_error = ""
        npm = shutil.which("npm")
        if npm is None or not (PROJECT_ROOT / "mobile" / "node_modules").is_dir():
            self.last_error = "Mobile startup unavailable: install Node.js and run npm install in mobile."
            print(f"[control] {self.last_error}")
            return
        command = [npm, "run", "start" if mode == "expo" else mode, "--", "--port", str(port)]
        try:
            environment = self.connection_environment(mode)
            # Inherit the terminal so Expo can display its QR code and shortcuts.
            self.process = subprocess.Popen(command, cwd=PROJECT_ROOT / "mobile", env=environment, start_new_session=True)
        except (OSError, ValueError) as exc:
            self.last_error = f"Could not start mobile: {exc}"
            print(f"[control] {self.last_error}")

    def stop(self) -> None:
        self.last_error = ""
        process = self.process
        if process is None:
            return
        try:
            os.killpg(process.pid, signal.SIGTERM)
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                os.killpg(process.pid, signal.SIGKILL)
                process.wait(timeout=5)
        except ProcessLookupError:
            process.wait(timeout=5)
        finally:
            self.process = None


class ControlHandler(BaseHTTPRequestHandler):
    supervisor: BackendSupervisor
    mobile: MobileSupervisor
    mobile_port: int = 8081

    def _json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _is_backend_proxy_path(self, path: str) -> bool:
        if path in LAUNCHER_GET_PATHS or path in LAUNCHER_POST_PATHS:
            return False
        return path in {"/health", "/metrics"} or path.startswith("/api/")

    def _request_origin_valid(self) -> tuple[bool, str]:
        try:
            host = urlsplit(f"//{self.headers.get('Host', '')}")
            expected_port = self.server.server_port
            if host.hostname not in LOOPBACK_HOSTS or (host.port or 80) != expected_port:
                return False, "Requests must target the local control server."
            origin = self.headers.get("Origin")
            if origin:
                parsed_origin = urlsplit(origin)
                if (
                    parsed_origin.scheme != "http"
                    or parsed_origin.hostname not in LOOPBACK_HOSTS
                    or (parsed_origin.port or 80) != expected_port
                ):
                    return False, "Cross-origin control requests are not allowed."
        except ValueError:
            return False, "Requests must target the local control server."
        return True, ""

    def _proxy_http(self, method: str, body: bytes | None = None) -> None:
        hop_by_hop = {"connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
                      "te", "trailers", "transfer-encoding", "upgrade", "host", "content-length"}
        headers = {k: v for k, v in self.headers.items() if k.lower() not in hop_by_hop}
        headers["Host"] = f"127.0.0.1:{self.supervisor.backend_port}"
        if body is not None:
            headers["Content-Length"] = str(len(body))
        conn = http.client.HTTPConnection("127.0.0.1", self.supervisor.backend_port, timeout=30)
        try:
            conn.request(method, self.path, body=body, headers=headers)
            upstream = conn.getresponse()
            data = upstream.read()
            self.send_response(upstream.status, upstream.reason)
            for key, value in upstream.getheaders():
                if key.lower() in hop_by_hop or key.lower() == "content-length":
                    continue
                self.send_header(key, value)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        except (OSError, http.client.HTTPException):
            self._json(HTTPStatus.SERVICE_UNAVAILABLE, {"error": "Backend is unavailable."})
        finally:
            conn.close()

    def _proxy_websocket(self) -> None:
        try:
            upstream = socket.create_connection(("127.0.0.1", self.supervisor.backend_port), timeout=5)
        except (OSError, http.client.HTTPException):
            self._json(HTTPStatus.SERVICE_UNAVAILABLE, {"error": "Backend is unavailable."})
            return
        try:
            lines = [f"{self.command} {self.path} HTTP/1.1"]
            for key, value in self.headers.items():
                if key.lower() == "host":
                    continue
                lines.append(f"{key}: {value}")
            lines.append(f"Host: 127.0.0.1:{self.supervisor.backend_port}")
            raw_request = ("\r\n".join(lines) + "\r\n\r\n").encode("latin-1")
            upstream.sendall(raw_request)
            downstream = self.connection
            upstream.settimeout(None)
            downstream.settimeout(None)
            sockets = [downstream, upstream]
            while True:
                readable, _, exceptional = select.select(sockets, [], sockets, 60)
                if exceptional:
                    break
                if not readable:
                    continue
                for sock in readable:
                    chunk = sock.recv(65536)
                    if not chunk:
                        return
                    target = upstream if sock is downstream else downstream
                    target.sendall(chunk)
        except OSError:
            return
        finally:
            try:
                upstream.close()
            except OSError:
                pass
            self.close_connection = True

    def do_GET(self) -> None:  # noqa: N802 - stdlib handler contract
        ok, reason = self._request_origin_valid()
        if not ok:
            self._json(HTTPStatus.FORBIDDEN, {"error": reason})
            return
        path = urlsplit(self.path).path
        if path in WEBSOCKET_PROXY_PATHS and self.headers.get("Upgrade", "").lower() == "websocket":
            self._proxy_websocket()
            return
        if path == "/":
            self.send_response(HTTPStatus.FOUND)
            self.send_header("Location", "/dist/Dashboard/DashboardPro.html")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
        elif path == "/api/status":
            self._json(HTTPStatus.OK, self.supervisor.status())
        elif path == "/api/log-tail":
            try:
                self._json(HTTPStatus.OK, {"lines": self.supervisor.log_tail()})
            except OSError as exc:
                self._json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": f"Cannot read backend log: {exc}"})
        elif path == "/api/mobile/status":
            with self.mobile.lock:
                self._json(HTTPStatus.OK, self.mobile.status())
        elif self._is_backend_proxy_path(path):
            self._proxy_http("GET")
        else:
            asset = _safe_frontend_file(path)
            if asset is None:
                self._json(HTTPStatus.NOT_FOUND, {"error": "Not found"})
                return
            content_type = mimetypes.guess_type(str(asset))[0] or "application/octet-stream"
            if content_type.startswith("text/") or content_type in {"application/javascript", "application/json"}:
                content_type += "; charset=utf-8"
            body = asset.read_bytes()
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

    def do_POST(self) -> None:  # noqa: N802 - stdlib handler contract
        try:
            ok, reason = self._request_origin_valid()
            if not ok:
                self._json(HTTPStatus.FORBIDDEN, {"error": reason})
                return
            path = urlsplit(self.path).path
            if self._is_backend_proxy_path(path):
                length = int(self.headers.get("Content-Length", "0"))
                if length < 0 or length > 1_048_576:
                    raise ValueError("Request is too large.")
                self._proxy_http("POST", self.rfile.read(length) if length else b"")
                return
            length = int(self.headers.get("Content-Length", "0"))
            if length < 0 or length > 4096:
                raise ValueError("Request is too large.")
            payload = json.loads(self.rfile.read(length) or b"{}")
            if not isinstance(payload, dict):
                raise ValueError("Request body must be a JSON object.")
            if path == "/api/start":
                result = self.supervisor.start(
                    payload.get("symbol", "NIFTY"),
                    payload.get("expiry", ""),
                    payload.get("broker"),
                    payload.get("credentials", {}),
                )
            elif path == "/api/credentials":
                result = self.supervisor.save_credentials(
                    payload.get("broker"),
                    payload.get("credentials", {}),
                )
            elif path == "/api/stop":
                result = self.supervisor.stop()
            elif path in {"/api/mobile/start", "/api/mobile/stop"}:
                with self.mobile.lock:
                    if path.endswith("/start"):
                        self.mobile.start(payload.get("mode", "expo"), self.mobile_port)
                    else:
                        self.mobile.stop()
                    result = self.mobile.status()
            else:
                self._json(HTTPStatus.NOT_FOUND, {"error": "Not found"})
                return
            self._json(HTTPStatus.OK, result)
        except (ValueError, json.JSONDecodeError) as exc:
            self._json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})

    def log_message(self, format: str, *args) -> None:
        print(f"[control] {self.address_string()} {format % args}")


def main() -> None:
    parser = argparse.ArgumentParser(description="mTerminals lightweight control GUI")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=5400)
    parser.add_argument("--backend-port", type=int, default=5500)
    parser.add_argument("--mobile", choices=("expo", "web", "android", "ios", "off"), default="off",
                        help="Optional mobile startup mode (default: off).")
    parser.add_argument("--mobile-port", type=int, default=8081)
    parser.add_argument("--mobile-host", help="Override the automatically detected computer IP for mobile data.")
    parser.add_argument(
        "--no-browser",
        action="store_true",
        help="Do not open the dashboard automatically.",
    )
    args = parser.parse_args()
    if args.host not in {"127.0.0.1", "localhost", "::1"}:
        raise SystemExit("Control GUI is loopback-only; use 127.0.0.1 or localhost.")

    supervisor = BackendSupervisor(backend_port=args.backend_port, control_port=args.port)
    ControlHandler.supervisor = supervisor
    server = ThreadingHTTPServer((args.host, args.port), ControlHandler)
    mobile = MobileSupervisor(backend_port=args.backend_port, host=args.mobile_host)
    ControlHandler.mobile = mobile
    ControlHandler.mobile_port = args.mobile_port
    atexit.register(supervisor.stop)
    atexit.register(mobile.stop)

    def shutdown(_signum, _frame):
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, shutdown)
    print(f"[control] dashboard available at http://{args.host}:{args.port}/")
    print("[control] analytics backend is stopped until Start Backend is clicked")
    if not args.no_browser:
        dashboard_url = f"http://{args.host}:{args.port}/"
        opener = threading.Timer(0.25, webbrowser.open, args=(dashboard_url,))
        opener.daemon = True
        opener.start()
    try:
        if args.mobile != "off":
            mobile.start(args.mobile, args.mobile_port)
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        mobile.stop()
        supervisor.stop()


if __name__ == "__main__":
    main()
