"""Unit tests for optional local Magpie gateway probe helper."""

from __future__ import annotations

import os
import socketserver
import threading
import unittest
from http.server import BaseHTTPRequestHandler
from unittest.mock import patch

from tether.node import magpie_gateway


class _FakeMagpieHandler(BaseHTTPRequestHandler):
    def do_GET(self):  # noqa: N802
        if self.path == "/v1/models":
            body = b'{"data":[{"id":"deepseek-chat"},{"id":"gpt-6.2-sol"}]}'
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        self.send_response(404)
        self.end_headers()

    def log_message(self, format, *args):  # noqa: A002
        return


class TestMagpieGateway(unittest.TestCase):
    def setUp(self) -> None:
        magpie_gateway._cached_probe = None

    def test_probes_running_loopback_magpie_and_reads_models(self) -> None:
        server = socketserver.TCPServer(("127.0.0.1", 0), _FakeMagpieHandler)
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with patch.dict(os.environ, {"TETHER_MAGPIE_URL": f"http://127.0.0.1:{port}"}):
                with patch("shutil.which", return_value="C:/bin/magpie.exe"):
                    status = magpie_gateway.magpie_status(use_cache=False)
            self.assertTrue(status["installed"])
            self.assertTrue(status["running"])
            self.assertEqual(status["url"], f"http://127.0.0.1:{port}")
            self.assertEqual(status["openai_base_url"], f"http://127.0.0.1:{port}/v1")
            self.assertEqual(status["models"], ["deepseek-chat", "gpt-6.2-sol"])
        finally:
            server.shutdown()
            server.server_close()

    def test_rejects_non_loopback_override(self) -> None:
        with patch.dict(os.environ, {"TETHER_MAGPIE_URL": "http://example.com:3425"}):
            base_url, host, port = magpie_gateway.resolve_magpie_url()
        self.assertEqual((base_url, host, port), ("http://127.0.0.1:3425", "127.0.0.1", 3425))


if __name__ == "__main__":
    unittest.main()
