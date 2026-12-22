import importlib.util
from pathlib import Path

import pytest


MODULE_PATH = Path(__file__).parents[2] / "scripts" / "control_server.py"
SPEC = importlib.util.spec_from_file_location("control_server", MODULE_PATH)
control_server = importlib.util.module_from_spec(SPEC)
assert SPEC.loader is not None
SPEC.loader.exec_module(control_server)


def test_rejects_invalid_symbol_without_starting_process(monkeypatch):
    supervisor = control_server.BackendSupervisor()
    monkeypatch.setattr(control_server.subprocess, "Popen", lambda *_a, **_k: pytest.fail("must not start"))

    with pytest.raises(ValueError, match="valid symbol"):
        supervisor.start("NIFTY; rm")


def test_control_root_redirects_to_dashboard_and_blocks_traversal(monkeypatch, tmp_path):
    dist_dir = tmp_path / "frontend" / "dist" / "Dashboard"
    dist_dir.mkdir(parents=True)
    (dist_dir / "DashboardPro.html").write_text("<h1>mTerminals</h1>", encoding="utf-8")
    (tmp_path / "secret.txt").write_text("nope", encoding="utf-8")
    monkeypatch.setattr(control_server, "PROJECT_ROOT", tmp_path)

    class Handler(control_server.ControlHandler):
        supervisor = control_server.BackendSupervisor(control_port=5401)
        mobile = control_server.MobileSupervisor()

    class NoRedirect(control_server.urllib.request.HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, msg, headers, newurl):
            return None

    server = control_server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = control_server.threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    opener = control_server.urllib.request.build_opener(NoRedirect)
    try:
        with pytest.raises(control_server.urllib.error.HTTPError) as redirect_err:
            opener.open(f"http://127.0.0.1:{server.server_port}/", timeout=2)
        assert redirect_err.value.code == 302
        assert redirect_err.value.headers["Location"] == "/dist/Dashboard/DashboardPro.html"

        with control_server.urllib.request.urlopen(
            f"http://127.0.0.1:{server.server_port}/dist/Dashboard/DashboardPro.html",
            timeout=2,
        ) as response:
            assert b"mTerminals" in response.read()

        assert control_server._safe_frontend_file("/../secret.txt") is None
        assert not hasattr(control_server, "CONTROL_PAGE")
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


def test_single_origin_proxy_returns_503_when_backend_stopped():
    class Handler(control_server.ControlHandler):
        supervisor = control_server.BackendSupervisor(backend_port=59997, control_port=5401)
        mobile = control_server.MobileSupervisor()

    server = control_server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = control_server.threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        assert not Handler._is_backend_proxy_path(Handler, "/api/status")
        assert Handler._is_backend_proxy_path(Handler, "/api/history")
        assert Handler._is_backend_proxy_path(Handler, "/health")
        with pytest.raises(control_server.urllib.error.HTTPError) as exc:
            control_server.urllib.request.urlopen(
                f"http://127.0.0.1:{server.server_port}/api/history?symbol=NIFTY",
                timeout=2,
            )
        assert exc.value.code == 503
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


def test_dashboard_status_url_stays_on_control_origin():
    supervisor = control_server.BackendSupervisor(backend_port=5599, control_port=5401)

    assert supervisor.status()["dashboardUrl"] == (
        "http://127.0.0.1:5401/dist/Dashboard/DashboardPro.html"
    )


def test_backend_ready_terminal_message_is_emitted_once(monkeypatch, capsys):
    class FakeProcess:
        pid = 1234
        returncode = None

        def poll(self):
            return None

    class HealthResponse:
        status = 200

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return None

    supervisor = control_server.BackendSupervisor()
    supervisor.process = FakeProcess()
    monkeypatch.setattr(
        control_server.urllib.request,
        "urlopen",
        lambda *_args, **_kwargs: HealthResponse(),
    )

    assert supervisor.status()["ready"] is True
    assert supervisor.status()["ready"] is True
    assert capsys.readouterr().out.count("Backend ready; opening the dashboard.") == 1


def test_backend_degraded_health_503_counts_as_ready_not_starting(monkeypatch):
    import io

    class FakeProcess:
        pid = 5678
        returncode = None

        def poll(self):
            return None

    def raise_degraded(*_args, **_kwargs):
        body = control_server.json.dumps({
            "service": "mterminals",
            "status": "degraded",
            "http": {"status": "ok"},
            "reasons": ["Option chain refresh timed out"],
        }).encode("utf-8")
        raise control_server.urllib.error.HTTPError(
            "http://127.0.0.1:5500/health", 503, "Service Unavailable", {}, io.BytesIO(body)
        )

    supervisor = control_server.BackendSupervisor()
    supervisor.process = FakeProcess()
    monkeypatch.setattr(control_server.urllib.request, "urlopen", raise_degraded)

    status = supervisor.status()
    assert status["ready"] is True
    assert status["degraded"] is True
    assert status["healthReason"] == "Option chain refresh timed out"


def test_backend_log_tail_is_bounded(monkeypatch, tmp_path):
    log_path = tmp_path / "runtime" / "control_backend.log"
    log_path.parent.mkdir()
    log_path.write_text("\n".join(f"log-{index}" for index in range(100)), encoding="utf-8")
    monkeypatch.setattr(control_server, "PROJECT_ROOT", tmp_path)

    lines = control_server.BackendSupervisor().log_tail()

    assert len(lines) == 80
    assert lines[0] == "log-20"
    assert lines[-1] == "log-99"


def test_log_tail_endpoint_returns_lines(monkeypatch, tmp_path):
    log_path = tmp_path / "runtime" / "control_backend.log"
    log_path.parent.mkdir()
    log_path.write_text("backend started\nwaiting for dashboard\n", encoding="utf-8")
    monkeypatch.setattr(control_server, "PROJECT_ROOT", tmp_path)

    class Handler(control_server.ControlHandler):
        supervisor = control_server.BackendSupervisor()
        mobile = control_server.MobileSupervisor()

    server = control_server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = control_server.threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        with control_server.urllib.request.urlopen(
            f"http://127.0.0.1:{server.server_port}/api/log-tail",
            timeout=2,
        ) as response:
            assert control_server.json.load(response) == {
                "lines": ["backend started", "waiting for dashboard"]
            }
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


def test_control_server_proxies_backend_http_and_blocks_cross_origin_posts():
    import http.server

    class UpstreamHandler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802
            body = control_server.json.dumps({"proxied": self.path}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_args):
            return

    upstream = control_server.ThreadingHTTPServer(("127.0.0.1", 0), UpstreamHandler)
    upstream_thread = control_server.threading.Thread(target=upstream.serve_forever, daemon=True)
    upstream_thread.start()

    class Handler(control_server.ControlHandler):
        supervisor = control_server.BackendSupervisor(backend_port=upstream.server_port)
        mobile = control_server.MobileSupervisor()

    server = control_server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = control_server.threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    control_url = f"http://127.0.0.1:{server.server_port}"
    try:
        with control_server.urllib.request.urlopen(
            f"{control_url}/api/symbols?scope=equity", timeout=2
        ) as response:
            assert control_server.json.load(response) == {"proxied": "/api/symbols?scope=equity"}

        cross_origin_stop = control_server.urllib.request.Request(
            f"{control_url}/api/stop",
            data=b"{}",
            method="POST",
            headers={"Origin": "http://127.0.0.1:9999", "Content-Type": "application/json"},
        )
        with pytest.raises(control_server.urllib.error.HTTPError) as error:
            control_server.urllib.request.urlopen(cross_origin_stop, timeout=2)
        assert error.value.code == 403

        same_origin_stop = control_server.urllib.request.Request(
            f"{control_url}/api/stop",
            data=b"{}",
            method="POST",
            headers={"Origin": control_url, "Content-Type": "application/json"},
        )
        with control_server.urllib.request.urlopen(same_origin_stop, timeout=2) as response:
            assert response.status == 200
            assert "Access-Control-Allow-Origin" not in response.headers
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)
        upstream.shutdown()
        upstream.server_close()
        upstream_thread.join(timeout=2)


def test_start_and_stop_manage_only_the_owned_backend(monkeypatch, tmp_path, capsys):
    calls = []

    class FakeProcess:
        pid = 4321
        returncode = None

        def poll(self):
            return self.returncode

        def terminate(self):
            calls.append("terminate")
            self.returncode = 0

        def wait(self, timeout):
            calls.append(("wait", timeout))
            return self.returncode

        def kill(self):
            calls.append("kill")
            self.returncode = -9

    def fake_popen(command, **kwargs):
        calls.append(("popen", command, kwargs))
        return FakeProcess()

    monkeypatch.setattr(control_server, "PROJECT_ROOT", tmp_path)
    monkeypatch.setattr(control_server.subprocess, "Popen", fake_popen)
    monkeypatch.setattr(
        control_server.urllib.request,
        "urlopen",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(OSError("not listening")),
    )
    supervisor = control_server.BackendSupervisor(backend_port=5599)

    started = supervisor.start("NIFTY", "2026-09-08", "UPSTOX", {"UPSTOX_ACCESS_TOKEN": "fresh-token"})
    assert "dashboard will connect automatically when ready" in capsys.readouterr().out
    assert started["running"] is True
    command = calls[0][1]
    assert command[-4:] == ["--symbol", "NIFTY", "--expiry", "08-Sep-2026"]
    assert "--http-port" in command and "5599" in command
    assert calls[0][2]["env"]["MARKET_DATA_PROVIDER"] == "UPSTOX"
    assert calls[0][2]["env"]["LIVE_FEED_PROVIDER"] == "UPSTOX"
    assert "http://127.0.0.1:5400" in calls[0][2]["env"]["ALLOWED_ORIGINS"]
    env_text = (tmp_path / ".env").read_text()
    assert "MARKET_DATA_PROVIDER=UPSTOX" in env_text
    assert "LIVE_FEED_PROVIDER=UPSTOX" in env_text
    assert "UPSTOX_ACCESS_TOKEN=fresh-token" in env_text

    stopped = supervisor.stop()
    assert stopped["running"] is False
    assert "terminate" in calls
    assert "kill" not in calls


def test_update_env_preserves_blank_credentials_and_other_settings(monkeypatch, tmp_path):
    monkeypatch.setattr(control_server, "PROJECT_ROOT", tmp_path)
    env_path = tmp_path / ".env"
    env_path.write_text("KEEP_ME=yes\nUPSTOX_ACCESS_TOKEN=old-token\n")
    control_server.update_env({"MARKET_DATA_PROVIDER": "UPSTOX", "UPSTOX_ACCESS_TOKEN": ""})
    text = env_path.read_text()
    assert "KEEP_ME=yes" in text
    assert "UPSTOX_ACCESS_TOKEN=old-token" in text
    assert "MARKET_DATA_PROVIDER=UPSTOX" in text


def test_save_single_credential_updates_only_selected_field_and_never_leaks_values(monkeypatch, tmp_path):
    monkeypatch.setattr(control_server, "PROJECT_ROOT", tmp_path)
    env_path = tmp_path / ".env"
    env_path.write_text(
        "BREEZE_API_KEY=keep-key\nBREEZE_API_SECRET=keep-secret\nBREEZE_API_SESSION=old-session\n",
        encoding="utf-8",
    )
    supervisor = control_server.BackendSupervisor()
    status = supervisor.save_credentials("BREEZE", {"BREEZE_API_SESSION": "new-session"})
    updated = env_path.read_text(encoding="utf-8")
    assert "BREEZE_API_KEY=keep-key" in updated
    assert "BREEZE_API_SECRET=keep-secret" in updated
    assert "BREEZE_API_SESSION=new-session" in updated
    assert status["broker"] == "BREEZE"
    assert status["configured"]["BREEZE"] == {
        "BREEZE_API_KEY": True,
        "BREEZE_API_SECRET": True,
        "BREEZE_API_SESSION": True,
    }
    serialized = control_server.json.dumps(status)
    assert "keep-key" not in serialized
    assert "keep-secret" not in serialized
    assert "new-session" not in serialized


def test_rejects_credentials_for_a_different_broker():
    supervisor = control_server.BackendSupervisor()
    with pytest.raises(ValueError, match="Unexpected broker credential"):
        supervisor.start("NIFTY", broker="UPSTOX", credentials={"SMARTAPI_PIN": "1234"})


def test_update_env_quotes_special_characters_and_rejects_newlines(monkeypatch, tmp_path):
    monkeypatch.setattr(control_server, "PROJECT_ROOT", tmp_path)
    control_server.update_env({"SHOONYA_PASSWORD": "secret #1"})
    assert "SHOONYA_PASSWORD='secret #1'" in (tmp_path / ".env").read_text()
    with pytest.raises(ValueError, match="new line"):
        control_server.update_env({"SHOONYA_PASSWORD": "secret\nINJECTED=yes"})


@pytest.mark.parametrize("mode,script", [("expo", "start"), ("web", "web"), ("android", "android"), ("ios", "ios")])
def test_mobile_launch_and_process_group_cleanup(monkeypatch, tmp_path, mode, script):
    from unittest.mock import Mock

    (tmp_path / "mobile" / "node_modules").mkdir(parents=True)
    monkeypatch.setattr(control_server, "PROJECT_ROOT", tmp_path)
    monkeypatch.setattr(control_server.shutil, "which", lambda _: "/usr/bin/npm")
    process = Mock(pid=12345)
    popen = Mock(return_value=process)
    killpg = Mock()
    monkeypatch.setattr(control_server.subprocess, "Popen", popen)
    monkeypatch.setattr(control_server.os, "killpg", killpg)
    mobile = control_server.MobileSupervisor(host="192.168.1.20")
    mobile.start(mode, 8090)
    environment = popen.call_args.kwargs["env"]
    assert environment["EXPO_PUBLIC_MTERMINALS_WS"] == "ws://192.168.1.20:5500/mobile-ws"
    assert environment["EXPO_PUBLIC_MTERMINALS_TOKEN"]
    popen.assert_called_once_with(
        ["/usr/bin/npm", "run", script, "--", "--port", "8090"],
        cwd=tmp_path / "mobile", env=environment, start_new_session=True,
    )
    mobile.stop()
    mobile.stop()
    killpg.assert_called_once_with(12345, control_server.signal.SIGTERM)
    process.wait.assert_called_once_with(timeout=10)


def test_mobile_reports_missing_dependencies_and_rejects_invalid_mode(monkeypatch):
    monkeypatch.setattr(control_server.shutil, "which", lambda _: None)
    mobile = control_server.MobileSupervisor()
    mobile.start("web", 8081)
    assert not mobile.status()["running"]
    assert "install Node.js" in mobile.status()["error"]
    with pytest.raises(ValueError, match="valid mobile mode"):
        mobile.start("invalid", 8081)
    mobile.stop()
    assert mobile.status()["error"] == ""


def test_mobile_configuration_reuses_token_and_custom_backend_port(monkeypatch, tmp_path):
    from dotenv import dotenv_values
    from urllib.parse import urlsplit
    monkeypatch.setattr(control_server, 'PROJECT_ROOT', tmp_path)
    mobile = control_server.MobileSupervisor(backend_port=5599)
    first = mobile.connection_environment('web')
    second = mobile.connection_environment('ios')
    assert first['EXPO_PUBLIC_MTERMINALS_WS'] == second['EXPO_PUBLIC_MTERMINALS_WS']
    url = urlsplit(first['EXPO_PUBLIC_MTERMINALS_WS'])
    values = dotenv_values(tmp_path / '.env')
    assert url.hostname == '127.0.0.1'
    assert url.port == 5599
    assert url.path == '/mobile-ws'
    assert url.query == ''
    assert first['EXPO_PUBLIC_MTERMINALS_TOKEN'] == values['MTERMINALS_MOBILE_TOKEN']
    assert values['MTERMINALS_MOBILE_WS_ENABLED'] == 'true'
