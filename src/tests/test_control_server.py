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


def test_control_page_contains_minimum_launcher_controls():
    page = control_server.CONTROL_PAGE
    assert 'id="symbol"' not in page
    assert 'id="expiry"' not in page
    assert "Start backend to open dashboard." not in page
    assert "Choose the symbol and expiry" not in page
    assert 'id="broker"' in page
    assert 'id="credentials"' in page
    assert 'id="modify-credentials"' in page
    assert '<option value="no" selected>Use saved</option>' in page
    assert 'id="start"' in page
    assert 'id="stop"' in page
    assert "Start Backend" in page
    assert "mTerminals Launcher" in page
    assert "result.lines.join('\\n')" in page
    assert 'id="mobile-mode"' in page
    assert 'id="mobile-start"' in page
    assert 'id="mobile-stop"' in page
    assert 'id="backend-log"' in page
    assert "refreshBackendLog()" in page
    assert 'target="_blank"' not in page
    assert "window.location.replace(s.dashboardUrl)" in page


def test_dashboard_control_origin_is_limited_to_local_backend_port():
    handler = object.__new__(control_server.ControlHandler)
    handler.supervisor = control_server.BackendSupervisor(backend_port=5599)

    assert handler._dashboard_origin_allowed("http://127.0.0.1:5599")
    assert handler._dashboard_origin_allowed("http://localhost:5599")
    assert not handler._dashboard_origin_allowed("http://127.0.0.1:5500")
    assert not handler._dashboard_origin_allowed("http://example.com:5599")


def test_dashboard_status_url_carries_the_control_port():
    supervisor = control_server.BackendSupervisor(backend_port=5599, control_port=5401)

    assert supervisor.status()["dashboardUrl"] == (
        "http://127.0.0.1:5599/dist/Dashboard/DashboardPro.html?controlPort=5401"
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


def test_dashboard_can_use_local_launcher_controls_with_cors():
    class Handler(control_server.ControlHandler):
        supervisor = control_server.BackendSupervisor(backend_port=5599)
        mobile = control_server.MobileSupervisor()

    server = control_server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = control_server.threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    control_url = f"http://127.0.0.1:{server.server_port}"
    dashboard_origin = "http://127.0.0.1:5599"
    try:
        status_request = control_server.urllib.request.Request(
            f"{control_url}/api/status",
            headers={"Origin": dashboard_origin},
        )
        with control_server.urllib.request.urlopen(status_request, timeout=2) as response:
            assert response.headers["Access-Control-Allow-Origin"] == dashboard_origin

        for path in ("/api/start", "/api/stop"):
            preflight = control_server.urllib.request.Request(
                f"{control_url}{path}",
                method="OPTIONS",
                headers={
                    "Origin": dashboard_origin,
                    "Access-Control-Request-Method": "POST",
                    "Access-Control-Request-Headers": "content-type",
                },
            )
            with control_server.urllib.request.urlopen(preflight, timeout=2) as response:
                assert response.status == 204
                assert response.headers["Access-Control-Allow-Methods"] == "GET, POST, OPTIONS"

        mobile_preflight = control_server.urllib.request.Request(
            f"{control_url}/api/mobile/start",
            method="OPTIONS",
            headers={
                "Origin": dashboard_origin,
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "content-type",
            },
        )
        with pytest.raises(control_server.urllib.error.HTTPError) as error:
            control_server.urllib.request.urlopen(mobile_preflight, timeout=2)
        assert error.value.code == 403

        stop_request = control_server.urllib.request.Request(
            f"{control_url}/api/stop",
            data=b"{}",
            method="POST",
            headers={"Origin": dashboard_origin, "Content-Type": "application/json"},
        )
        with control_server.urllib.request.urlopen(stop_request, timeout=2) as response:
            assert response.headers["Access-Control-Allow-Origin"] == dashboard_origin
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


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
    assert "dashboard will open automatically when ready" in capsys.readouterr().out
    assert started["running"] is True
    command = calls[0][1]
    assert command[-4:] == ["--symbol", "NIFTY", "--expiry", "08-Sep-2026"]
    assert "--http-port" in command and "5599" in command
    assert calls[0][2]["env"]["MARKET_DATA_PROVIDER"] == "UPSTOX"
    assert calls[0][2]["env"]["LIVE_FEED_PROVIDER"] == "UPSTOX"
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
