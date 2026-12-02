"""Unit tests for strict local Magpie gateway verification."""

from __future__ import annotations

import json
import os
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest import mock

from tether.node import magpie_gateway


class _StubHandler(BaseHTTPRequestHandler):
    status_code = 200
    body = b"{}"

    def do_GET(self) -> None:  # noqa: N802
        self.send_response(self.status_code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(self.body)))
        self.end_headers()
        self.wfile.write(self.body)

    def log_message(self, format: str, *args: object) -> None:
        return


def _start_server(status_code: int, payload: object) -> tuple[ThreadingHTTPServer, int]:
    body = payload if isinstance(payload, bytes) else json.dumps(payload).encode("utf-8")

    class Handler(_StubHandler):
        pass

    Handler.status_code = status_code
    Handler.body = body
    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, int(server.server_port)


class TestMagpieGateway(unittest.TestCase):
    def test_rejects_non_loopback_env_override(self) -> None:
        with mock.patch.object(os, "environ", {**os.environ, "TETHER_MAGPIE_URL": "https://evil.example:9999"}):
            base_url, host, port = magpie_gateway.resolve_magpie_url()
        self.assertEqual((base_url, host, port), ("http://127.0.0.1:3425", "127.0.0.1", 3425))

    def test_unverified_404_http_server_is_reachable_not_running(self) -> None:
        server, port = _start_server(404, {"error": "not found"})
        try:
            with mock.patch.object(os, "environ", {**os.environ, "TETHER_MAGPIE_URL": f"http://127.0.0.1:{port}"}):
                with mock.patch("tether.node.magpie_gateway.shutil.which", return_value=None):
                    status = magpie_gateway.magpie_status(use_cache=False)
            self.assertFalse(status["installed"])
            self.assertTrue(status["reachable"])
            self.assertFalse(status["verified"])
            self.assertFalse(status["running"])
            self.assertEqual(status["models"], [])
        finally:
            server.shutdown()
            server.server_close()

    def test_invalid_200_json_without_models_data_is_not_verified(self) -> None:
        for payload in ({"hello": "world"}, {"object": "list", "data": []}):
            server, port = _start_server(200, payload)
            try:
                with mock.patch.object(os, "environ", {**os.environ, "TETHER_MAGPIE_URL": f"http://127.0.0.1:{port}"}):
                    status = magpie_gateway.magpie_status(use_cache=False)
                self.assertTrue(status["reachable"])
                self.assertFalse(status["verified"])
                self.assertFalse(status["running"])
            finally:
                server.shutdown()
                server.server_close()

    def test_valid_openai_models_payload_marks_verified_and_running(self) -> None:
        server, port = _start_server(
            200,
            {"object": "list", "data": [{"id": "gpt-6.2-sol"}, {"id": "claude-opus-5-5"}]},
        )
        try:
            with mock.patch.object(os, "environ", {**os.environ, "TETHER_MAGPIE_URL": f"http://127.0.0.1:{port}"}):
                status = magpie_gateway.magpie_status(use_cache=False)
            self.assertTrue(status["reachable"])
            self.assertTrue(status["verified"])
            self.assertTrue(status["running"])
            self.assertEqual(status["models"], ["gpt-6.2-sol", "claude-opus-5-5"])
        finally:
            server.shutdown()
            server.server_close()

    def test_closed_port_reports_unreachable(self) -> None:
        server, port = _start_server(200, {"data": []})
        server.shutdown()
        server.server_close()
        with mock.patch.object(os, "environ", {**os.environ, "TETHER_MAGPIE_URL": f"http://127.0.0.1:{port}"}):
            status = magpie_gateway.magpie_status(timeout=0.1, use_cache=False)
        self.assertFalse(status["reachable"])
        self.assertFalse(status["verified"])
        self.assertFalse(status["running"])

    def test_start_and_stop_magpie_manage_pid_and_status(self) -> None:
        server, port = _start_server(200, {"object": "list", "data": []})
        fake_proc = mock.MagicMock()
        fake_proc.pid = 43210
        fake_proc.poll.return_value = None
        try:
            import tempfile
            from pathlib import Path

            with tempfile.TemporaryDirectory() as tmp:
                pid_path = Path(tmp) / "magpie.pid"
                with mock.patch.object(os, "environ", {**os.environ, "TETHER_MAGPIE_URL": f"http://127.0.0.1:{port}"}), \
                     mock.patch("tether.node.magpie_gateway._magpie_pid_file", return_value=pid_path), \
                     mock.patch("tether.node.magpie_gateway.shutil.which", return_value="C:/fake/magpie.exe"), \
                     mock.patch("tether.node.magpie_gateway.subprocess.Popen", return_value=fake_proc) as popen_mock:
                    # First probe reports closed port before server url matches, so start launches Popen.
                    with mock.patch(
                        "tether.node.magpie_gateway.magpie_status",
                        side_effect=[
                            {"installed": True, "reachable": False, "gateway_detected": False, "verified": False, "running": False, "url": f"http://127.0.0.1:{port}", "models": []},
                            {"installed": True, "reachable": True, "gateway_detected": True, "verified": False, "running": False, "url": f"http://127.0.0.1:{port}", "models": []},
                        ],
                    ):
                        started = magpie_gateway.start_magpie(timeout=0.5)
                    self.assertTrue(started["gateway_detected"])
                    popen_mock.assert_called_once()
                    self.assertEqual(pid_path.read_text(encoding="utf-8"), "43210")

                    with mock.patch("tether.node.magpie_gateway._terminate_pid") as term_pid:
                        stopped = magpie_gateway.stop_magpie()
                    fake_proc.terminate.assert_called_once()
                    term_pid.assert_not_called()
                    self.assertFalse(pid_path.exists())
                    self.assertTrue(stopped["gateway_detected"])
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    unittest.main()
