#!/usr/bin/env python3
"""Lightweight local launcher for the mTerminals analytics backend.

Run this small supervisor instead of starting ``python -m main`` directly.
The control page remains available while the market backend is stopped.
"""

from __future__ import annotations

import argparse
import atexit
import json
import os
import re
import signal
import shutil
import secrets
import socket
import subprocess
import sys
import threading
from urllib.parse import urlsplit
import urllib.request
import webbrowser
from datetime import datetime
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


PROJECT_ROOT = Path(__file__).resolve().parent.parent
BACKEND_URL = "http://127.0.0.1:5500"
SYMBOL_RE = re.compile(r"^[A-Z0-9][A-Z0-9 .&_-]{0,63}$")
DATA_PROVIDERS = {"SMARTAPI", "UPSTOX", "KITE", "SHOONYA", "BREEZE", "KOTAK", "NSE_BSE"}
BROKER_CREDENTIALS = {
    "SMARTAPI": (("SMARTAPI_KEY", "API key"), ("SMARTAPI_CLIENT_CODE", "Client code"), ("SMARTAPI_PIN", "PIN"), ("SMARTAPI_TOTP_SECRET", "TOTP secret")),
    "UPSTOX": (("UPSTOX_ACCESS_TOKEN", "Daily access token"),),
    "KITE": (("KITE_API_KEY", "API key"), ("KITE_ACCESS_TOKEN", "Daily access token")),
    "SHOONYA": (("SHOONYA_USER_ID", "User ID"), ("SHOONYA_PASSWORD", "Password"), ("SHOONYA_TOTP_SECRET", "TOTP secret"), ("SHOONYA_VENDOR_CODE", "Vendor code"), ("SHOONYA_API_SECRET", "API secret")),
    "BREEZE": (("BREEZE_API_KEY", "API key"), ("BREEZE_API_SECRET", "API secret"), ("BREEZE_API_SESSION", "Daily API session")),
    "KOTAK": (("KOTAK_CONSUMER_KEY", "Consumer key"), ("KOTAK_MOBILE", "Mobile number"), ("KOTAK_UCC", "UCC"), ("KOTAK_TOTP_SECRET", "TOTP secret"), ("KOTAK_MPIN", "MPIN")),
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


CONTROL_PAGE = """<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>mTerminals Control</title><style>
:root{color-scheme:dark;font-family:Inter,system-ui,sans-serif;background:#07101f;color:#e8eef8}*{box-sizing:border-box}[hidden]{display:none!important}
body{margin:0;height:100vh;height:100dvh;padding:14px;display:grid;place-items:center;overflow:hidden;background:radial-gradient(circle at top,#12233e,#07101f 55%)}
main{width:min(620px,100%);max-height:calc(100vh - 28px);max-height:calc(100dvh - 28px);display:flex;flex-direction:column;border:1px solid #263b59;border-radius:18px;background:#0c1729;box-shadow:0 24px 70px #0008;overflow:hidden}
.header{padding:20px 22px 0;flex:none}.header-top{display:flex;align-items:flex-start;justify-content:space-between;gap:16px}.form-scroll{min-height:0;flex:1 1 auto;padding:0 22px 18px;overflow-y:auto;overscroll-behavior:contain;scrollbar-gutter:stable}.footer{padding:12px 22px 18px;border-top:1px solid #263b59;background:#0c1729;box-shadow:0 -10px 24px #07101fcc;flex:none}
h1{font-size:22px;margin:0}.status{display:flex;align-items:center;gap:9px;padding:9px 12px;border-radius:10px;background:#101f35;white-space:nowrap}
.dot{width:10px;height:10px;border-radius:50%;background:#64748b}.dot.ready{background:#22c55e}.dot.starting{background:#f59e0b}.dot.stopped{background:#ef4444}
label{display:block;color:#aebdd2;font-size:12px;margin:11px 0 5px}input,select{width:100%;padding:9px 11px;border:1px solid #314662;border-radius:9px;background:#081321;color:#f5f8fc;font-size:14px}
.broker-settings-grid{display:grid;grid-template-columns:1fr 1fr;gap:14px;align-items:start}.credential-grid{display:grid;grid-template-columns:1fr 1fr;column-gap:12px}.credentials{margin-top:12px;padding:10px 12px 12px;border:1px solid #263b59;border-radius:10px}.broker-settings-grid .credentials{min-width:0;margin-top:0;padding:0;border:0}.credentials legend{color:#aebdd2;font-size:12px}.hint{color:#7186a4;font-size:11px;margin:7px 0 0}
.backend-log{max-height:170px;min-height:80px;margin:0;padding:8px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;border:1px solid #263b59;border-radius:8px;background:#081321;color:#b9c9de;font:10px/1.45 ui-monospace,SFMono-Regular,monospace}
.actions{display:grid;grid-template-columns:1fr 1fr;gap:10px}button,a.button{border:0;border-radius:9px;padding:11px;text-align:center;font-weight:700;text-decoration:none;cursor:pointer}
#start{background:#22c55e;color:#052e16}#stop{background:#ef4444;color:white}.button{display:block;margin-top:8px;background:#2563eb;color:white}.button.disabled{opacity:.4;pointer-events:none}
button:disabled{opacity:.4;cursor:not-allowed}input:disabled,select:disabled{opacity:.55;cursor:not-allowed}.msg{min-height:16px;margin-top:7px;color:#fbbf24;font-size:12px}
@media(max-width:520px){body{padding:0;place-items:stretch}main{width:100%;height:100vh;height:100dvh;border:0;border-radius:0}.header{padding:14px 16px 0}.form-scroll{padding:0 16px 12px}.footer{padding:10px 16px 12px}.broker-settings-grid{grid-template-columns:1fr;gap:0}.broker-settings-grid .credentials{margin-top:12px}.credential-grid{grid-template-columns:1fr}h1{font-size:19px}}
@media(max-height:650px){.header{padding-top:12px}.status{margin-top:5px}.form-scroll{padding-bottom:10px}label{margin-top:8px}.footer{padding-top:9px;padding-bottom:9px}}
</style></head><body><main>
<div class="header"><div class="header-top"><div><h1>mTerminals Launcher</h1></div>
<div class="status"><span id="dot" class="dot stopped"></span><strong id="status">Backend stopped</strong></div></div>
<p id="backend-hint" class="hint" hidden></p>
</div><div class="form-scroll">
<div id="broker-settings" class="broker-settings-grid">
<div>
<label for="broker">Market-data broker</label><select id="broker">
<option value="SMARTAPI">Angel One (SmartAPI)</option><option value="UPSTOX">Upstox</option>
<option value="KITE">Zerodha (Kite)</option><option value="SHOONYA">Shoonya</option>
<option value="BREEZE">ICICI Direct (Breeze)</option><option value="KOTAK">Kotak Neo</option>
<option value="NSE_BSE">NSE/BSE public data</option></select>
</div>
<fieldset id="credentials" class="credentials">
<label for="modify-credentials">Broker credentials</label><select id="modify-credentials"><option value="no" selected>Use saved</option><option value="yes">Edit</option></select>
<div id="credential-fields" class="credential-grid" hidden></div><p id="credential-hint" class="hint" hidden>Leave a field blank to keep its existing value in .env.</p></fieldset>
</div>
<p style="margin:7px 0 0;color:#7186a4;font-size:11px">Live-order execution broker remains the protected <code>EXECUTION_BROKER</code> configured in .env.</p>
<fieldset class="credentials"><legend>Mobile app</legend>
<div id="mobile-status" class="hint">Checking mobile server…</div>
<label for="mobile-mode">Open mobile in</label>
<select id="mobile-mode"><option value="expo">Expo (QR code)</option><option value="web">Web browser</option><option value="android">Android emulator</option><option value="ios">iOS simulator</option></select>
<div class="actions" style="margin-top:10px"><button id="mobile-start">Start Mobile</button><button id="mobile-stop">Stop Mobile</button></div>
<p class="hint">Stop mobile before choosing another mode. Expo QR code appears in the terminal.</p>
<div id="mobile-msg" class="msg"></div></fieldset>
<fieldset class="credentials"><legend>Backend log</legend>
<pre id="backend-log" class="backend-log" role="log" aria-live="off">Waiting for backend startup…</pre></fieldset>
</div><div class="footer">
<div class="actions"><button id="start">Start Backend</button><button id="stop">Stop Backend</button></div>
<a id="dashboard" class="button disabled" href="http://127.0.0.1:5500/dist/Dashboard/DashboardPro.html">Open Dashboard</a>
<div id="msg" class="msg"></div>
</div></main><script>
const $=id=>document.getElementById(id);let busy=false;
const credentialSchema=__CREDENTIAL_SCHEMA__;
function drawCredentials(){const fields=$('credential-fields');fields.replaceChildren();const schema=credentialSchema[$('broker').value]||[];$('credentials').style.display=schema.length?'block':'none';$('broker-settings').style.gridTemplateColumns=schema.length?'':'1fr';const open=$('modify-credentials').value==='yes'&&schema.length>0;fields.hidden=!open;$('credential-hint').hidden=!open;if(!open)return;for(const [key,label] of schema){const group=document.createElement('div');const l=document.createElement('label');l.htmlFor='cred-'+key;l.textContent=label;const input=document.createElement('input');input.id='cred-'+key;input.dataset.envKey=key;input.type='password';input.autocomplete='off';input.placeholder='Existing value remains if blank';group.append(l,input);fields.append(group)}}
function credentials(){return Object.fromEntries([...document.querySelectorAll('[data-env-key]')].map(input=>[input.dataset.envKey,input.value]))}
async function request(path,body){const r=await fetch(path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});const d=await r.json();if(!r.ok)throw new Error(d.error||'Request failed');return d}
async function refreshBackendLog(){const log=$('backend-log');try{const result=await request('/api/log-tail');const text=result.lines.join('\\n')||'Waiting for backend startup…';if(log.textContent!==text){log.textContent=text;log.scrollTop=log.scrollHeight}}catch(e){log.textContent='Cannot read backend log: '+e.message}}
function paint(s){$('status').textContent=s.ready?'Backend ready':s.running?'Backend starting…':'Backend stopped';$('dot').className='dot '+(s.ready?'ready':s.running?'starting':'stopped');$('start').disabled=busy||s.running;$('stop').disabled=busy||!s.running;$('broker').disabled=s.running;$('modify-credentials').disabled=s.running;document.querySelectorAll('[data-env-key]').forEach(input=>input.disabled=s.running);$('dashboard').classList.toggle('disabled',!s.ready);$('dashboard').href=s.dashboardUrl;const hint=$('backend-hint');hint.hidden=!s.running;hint.textContent=s.running?'Data-source settings are locked while the backend is active. Stop Backend before changing the broker.':'';if(s.error)$('msg').textContent=s.error;else if(!busy)$('msg').textContent=''}
async function refresh(){try{const s=await request('/api/status');paint(s);if(s.ready)window.location.replace(s.dashboardUrl)}catch(e){$('msg').textContent=e.message}}
$('broker').onchange=drawCredentials;
$('modify-credentials').onchange=drawCredentials;
function setBusy(value){busy=value;$('start').disabled=value||$('status').textContent!=='Backend stopped';$('stop').disabled=value||$('status').textContent==='Backend stopped'}
$('start').onclick=async()=>{setBusy(true);$('msg').textContent='Saving configuration and starting…';try{paint(await request('/api/start',{broker:$('broker').value,credentials:credentials()}))}catch(e){$('msg').textContent=e.message}finally{setBusy(false);refresh()}};
$('stop').onclick=async()=>{if(!confirm('Stop the analytics backend completely?'))return;setBusy(true);$('msg').textContent='Stopping…';try{paint(await request('/api/stop',{}));$('msg').textContent='Backend stopped.'}catch(e){$('msg').textContent=e.message}finally{setBusy(false);refresh()}};
let mobileBusy=false;
async function refreshMobile(){try{const s=await request('/api/mobile/status');$('mobile-status').textContent=s.running?'Mobile server running ('+s.mode+')':'Mobile server stopped';$('mobile-start').disabled=mobileBusy||s.running;$('mobile-stop').disabled=mobileBusy||!s.running;$('mobile-mode').disabled=mobileBusy||s.running;if(s.running)$('mobile-mode').value=s.mode;$('mobile-msg').textContent=s.error||''}catch(e){$('mobile-msg').textContent=e.message}}
async function mobileAction(action){mobileBusy=true;await refreshMobile();try{await request('/api/mobile/'+action,{mode:$('mobile-mode').value})}catch(e){$('mobile-msg').textContent=e.message}finally{mobileBusy=false;await refreshMobile()}}
$('mobile-start').onclick=()=>mobileAction('start');$('mobile-stop').onclick=()=>mobileAction('stop');
drawCredentials();refresh();refreshMobile();refreshBackendLog();setInterval(refresh,1000);setInterval(refreshMobile,1500);setInterval(refreshBackendLog,1000);
</script></body></html>"""


class BackendSupervisor:
    def __init__(self, *, backend_port: int = 5500, control_port: int = 5400) -> None:
        self.backend_port = backend_port
        self.control_port = control_port
        self.backend_url = f"http://127.0.0.1:{backend_port}"
        self.process: subprocess.Popen | None = None
        self.log_handle = None
        self.last_error = ""
        self.last_broker = "SMARTAPI"
        self._ready_reported = False
        self._lock = threading.RLock()

    def _ready(self) -> bool:
        if not self.running:
            return False
        try:
            with urllib.request.urlopen(f"{self.backend_url}/health", timeout=0.25) as response:
                return response.status == HTTPStatus.OK
        except Exception:
            return False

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
            ready = self._ready()
            if ready and not self._ready_reported:
                print("[control] Backend ready; opening the dashboard.", flush=True)
                self._ready_reported = True
            return {
                "running": self.running,
                "ready": ready,
                "pid": self.process.pid if self.running else None,
                "dashboardUrl": (
                    f"{self.backend_url}/dist/Dashboard/DashboardPro.html"
                    f"?controlPort={self.control_port}"
                ),
                "error": self.last_error,
            }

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
        broker = (broker or self.last_broker).strip().upper()
        if broker not in DATA_PROVIDERS:
            raise ValueError("Select a valid market-data broker.")
        credentials = credentials or {}
        if not isinstance(credentials, dict):
            raise ValueError("Broker credentials must be valid fields.")
        allowed_keys = {key for key, _label in BROKER_CREDENTIALS[broker]}
        if set(credentials) - allowed_keys:
            raise ValueError("Unexpected broker credential field.")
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
                "[control] Backend starting; dashboard will open automatically when ready.",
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
        self._add_dashboard_cors_headers()
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _dashboard_origin_allowed(self, origin: str) -> bool:
        try:
            parsed = urlsplit(origin)
            return (
                parsed.scheme == "http"
                and parsed.hostname in {"127.0.0.1", "localhost", "::1"}
                and parsed.port == self.supervisor.backend_port
                and not parsed.username
                and not parsed.password
            )
        except ValueError:
            return False

    def _add_dashboard_cors_headers(self) -> None:
        origin = self.headers.get("Origin", "")
        if (
            self.path in {"/api/status", "/api/start", "/api/stop"}
            and self._dashboard_origin_allowed(origin)
        ):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")

    def do_OPTIONS(self) -> None:
        if (
            self.path not in {
                "/api/status",
                "/api/start",
                "/api/stop",
            }
            or not self._dashboard_origin_allowed(self.headers.get("Origin", ""))
        ):
            self.send_error(HTTPStatus.FORBIDDEN)
            return
        self.send_response(HTTPStatus.NO_CONTENT)
        self._add_dashboard_cors_headers()
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Max-Age", "600")
        self.end_headers()

    def do_GET(self) -> None:  # noqa: N802 - stdlib handler contract
        if self.path == "/":
            schema = json.dumps(BROKER_CREDENTIALS).replace("<", "\\u003c")
            body = CONTROL_PAGE.replace("__CREDENTIAL_SCHEMA__", schema).replace(BACKEND_URL, self.supervisor.backend_url).encode()
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
        elif self.path == "/api/status":
            self._json(HTTPStatus.OK, self.supervisor.status())
        elif self.path == "/api/log-tail":
            try:
                self._json(HTTPStatus.OK, {"lines": self.supervisor.log_tail()})
            except OSError as exc:
                self._json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": f"Cannot read backend log: {exc}"})
        elif self.path == "/api/mobile/status":
            with self.mobile.lock:
                self._json(HTTPStatus.OK, self.mobile.status())
        else:
            self._json(HTTPStatus.NOT_FOUND, {"error": "Not found"})

    def do_POST(self) -> None:  # noqa: N802 - stdlib handler contract
        try:
            host = urlsplit(f"//{self.headers.get('Host', '')}")
            loopback_hosts = {"127.0.0.1", "localhost", "::1"}
            expected_port = self.server.server_port
            if host.hostname not in loopback_hosts or (host.port or 80) != expected_port:
                self._json(HTTPStatus.FORBIDDEN, {"error": "Requests must target the local control server."})
                return
            origin = self.headers.get("Origin")
            if origin:
                parsed_origin = urlsplit(origin)
                if (parsed_origin.scheme != "http"
                        or parsed_origin.hostname not in loopback_hosts
                        or not (
                            (parsed_origin.port or 80) == expected_port
                            or (
                                self.path in {"/api/start", "/api/stop"}
                                and (parsed_origin.port or 80) == self.supervisor.backend_port
                            )
                        )):
                    self._json(HTTPStatus.FORBIDDEN, {"error": "Cross-origin control requests are not allowed."})
                    return
            length = int(self.headers.get("Content-Length", "0"))
            if length < 0 or length > 4096:
                raise ValueError("Request is too large.")
            payload = json.loads(self.rfile.read(length) or b"{}")
            if not isinstance(payload, dict):
                raise ValueError("Request body must be a JSON object.")
            if self.path == "/api/start":
                result = self.supervisor.start(
                    payload.get("symbol", "NIFTY"),
                    payload.get("expiry", ""),
                    payload.get("broker"),
                    payload.get("credentials", {}),
                )
            elif self.path == "/api/stop":
                result = self.supervisor.stop()
            elif self.path in {"/api/mobile/start", "/api/mobile/stop"}:
                with self.mobile.lock:
                    if self.path.endswith("/start"):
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
                        help="Optional mobile startup mode (default: off; start it later from the launcher page).")
    parser.add_argument("--mobile-port", type=int, default=8081)
    parser.add_argument("--mobile-host", help="Override the automatically detected computer IP for mobile data.")
    parser.add_argument(
        "--no-browser",
        action="store_true",
        help="Do not open the launcher page automatically.",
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
    print(f"[control] launcher available at http://{args.host}:{args.port}/")
    print("[control] analytics backend is stopped until Start Backend is clicked")
    if not args.no_browser:
        launcher_url = f"http://{args.host}:{args.port}/"
        opener = threading.Timer(0.25, webbrowser.open, args=(launcher_url,))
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
