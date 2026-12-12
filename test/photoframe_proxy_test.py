"""Synthetic loopback coverage; never connects to the configured Pi/upstream."""
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import importlib.util
import ipaddress
from pathlib import Path
import socket
import threading
import time
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("gateway", Path(__file__).parents[1] / "deploy/photoframe-lan/photoframe-proxy.py")
gateway = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gateway)

FRAME_RESPONSES = {
    "/photoframe/": ("text/html", b"<!doctype html><title>Frame</title>"),
    "/api/photoframe/time": ("application/json", b'{"time":"12:00:00"}'),
    "/assets/photoframe-current-" + "a" * 64 + ".png": ("image/png", b"fixture revision bytes"),
}


class TestServer(ThreadingHTTPServer):
    daemon_threads = False


class ProxyTest(unittest.TestCase):
    def setUp(self):
        self.visits = []
        visits = self.visits

        class Upstream(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                visits.append((self.path, dict(self.headers)))
                try:
                    if self.path.endswith("headers.png"):
                        for byte in b"HTTP/1.1 200 OK\r\nContent-Type: image/png\r\n\r\n":
                            self.wfile.write(bytes([byte]))
                            self.wfile.flush()
                            time.sleep(0.02)
                        return
                    status = 302 if self.path.endswith("redirect.png") else 404 if self.path.endswith("missing.png") else 200
                    content_type, body = FRAME_RESPONSES.get(self.path, ("image/png", b"fixture"))
                    if self.path.endswith("fallback.js"):
                        content_type = "text/html"
                    self.send_response(status)
                    self.send_header("Content-Type", content_type)
                    self.send_header("Location", "/assets/destination.png")
                    if self.path.endswith("truncated.png"):
                        self.send_header("Content-Length", "100")
                        self.send_header("Cache-Control", "max-age=31536000")
                    self.end_headers()
                    if self.path.endswith("full.png"):
                        self.wfile.write(b"x" * gateway.MAX_BODY)
                    elif self.path.endswith("oversize.png"):
                        self.wfile.write(b"x" * (gateway.MAX_BODY + 1))
                    elif self.path.endswith("body.png"):
                        for _ in range(100):
                            self.wfile.write(b"x")
                            self.wfile.flush()
                            time.sleep(0.02)
                    else:
                        self.wfile.write(body)
                except (BrokenPipeError, ConnectionResetError):
                    pass

        class QuietGateway(gateway.Handler):
            def log_message(self, *args):
                pass

        self.upstream = TestServer(("127.0.0.1", 0), Upstream)
        self.proxy = TestServer(("127.0.0.1", 0), QuietGateway)
        self.overrides = patch.multiple(gateway,
            UPSTREAM="http://127.0.0.1:" + str(self.upstream.server_port),
            LAN=ipaddress.ip_network("127.0.0.0/8"),
            UPSTREAM_TIMEOUT=0.2, CLIENT_TIMEOUT=0.2)
        self.overrides.start()
        self.threads = [threading.Thread(target=s.serve_forever, kwargs={"poll_interval": 0.01}) for s in (self.upstream, self.proxy)]
        for thread in self.threads:
            thread.start()

    def tearDown(self):
        for server in (self.proxy, self.upstream):
            server.shutdown()
            server.server_close()
        for thread in self.threads:
            thread.join()
        self.overrides.stop()

    def request(self, path, method="GET", headers=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.proxy.server_port, timeout=2)
        try:
            connection.request(method, path, headers=headers or {})
            response = connection.getresponse()
            return response.status, response.read()
        finally:
            connection.close()

    def test_serves_frame_journey_but_denies_management_routes_and_headers(self):
        private = {"Authorization": "synthetic", "Cookie": "synthetic", "X-Show-Manager-Access": "synthetic"}
        for path, (_, body) in FRAME_RESPONSES.items():
            with self.subTest(path=path):
                self.assertEqual(self.request(path, headers=private), (200, body))
        for path in ("/", "/api/status", "/assets/../api/status", "http://foreign.invalid/photoframe/"):
            self.assertEqual(self.request(path)[0], 404)
        self.assertEqual(self.request("/api/tv/power-toggle", "POST")[0], 405)
        self.assertEqual([path for path, _ in self.visits], list(FRAME_RESPONSES))
        for _, headers in self.visits:
            self.assertFalse({name.lower() for name in private} & {name.lower() for name in headers})
        self.assertEqual(self.request("/assets/fallback.js")[0], 404)

    def test_truncated_declared_body_is_rejected(self):
        status, body = self.request("/assets/truncated.png")
        self.assertEqual(status, 502)
        self.assertNotIn(b"fixture", body)

    def test_exact_body_limit_and_head(self):
        with patch.object(gateway, "UPSTREAM_TIMEOUT", 2):
            self.assertEqual(self.request("/assets/full.png"), (200, b"x" * gateway.MAX_BODY))
            self.assertEqual(self.request("/assets/oversize.png")[0], 502)
        self.assertEqual(self.request("/assets/a.png", "HEAD"), (200, b""))

    def test_client_outside_lan_never_reaches_upstream(self):
        with patch.object(gateway, "LAN", ipaddress.ip_network("192.0.2.0/24")):
            self.assertEqual(self.request("/photoframe/")[0], 403)
        self.assertEqual(self.visits, [])

    def test_total_deadline_covers_trickling_headers_and_body(self):
        for suffix in ("headers.png", "body.png"):
            start = time.monotonic()
            self.assertEqual(self.request("/assets/" + suffix)[0], 502)
            self.assertLess(time.monotonic() - start, 0.8)

    def test_idle_and_incomplete_clients_timeout_before_do_get(self):
        for initial in (b"", b"GET /photoframe/ HTTP/1.1\r\nHost: localhost\r\n"):
            with socket.create_connection(("127.0.0.1", self.proxy.server_port), timeout=2) as client:
                client.sendall(initial)
                self.assertEqual(client.recv(1024), b"")
        self.assertEqual(self.visits, [])

    def test_errors_and_redirects_close_owned_connection_without_following(self):
        original = gateway.HTTPConnection
        closed = []
        def connect(*args, **kwargs):
            connection = original(*args, **kwargs)
            close = connection.close
            def tracked_close():
                closed.append(True)
                close()
            connection.close = tracked_close
            return connection
        with patch.object(gateway, "HTTPConnection", side_effect=connect):
            self.assertEqual(self.request("/assets/missing.png")[0], 404)
            self.assertEqual(self.request("/assets/redirect.png")[0], 502)
        self.assertGreaterEqual(len(closed), 2)
        self.assertEqual([visit[0] for visit in self.visits], ["/assets/missing.png", "/assets/redirect.png"])


if __name__ == "__main__":
    unittest.main()
