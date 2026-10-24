#!/usr/bin/env python3
"""Read-only LAN gateway to Show Manager's photoframe demo over Tailscale."""
import argparse
from http.client import HTTPConnection, HTTPException
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import ipaddress
import re
import socket
import threading
from urllib.parse import urlsplit

UPSTREAM = 'http://100.65.130.34:4791'
LAN = ipaddress.ip_network('192.168.68.0/24')
MAX_BODY = 5 * 1024 * 1024
UPSTREAM_TIMEOUT = 8
CLIENT_TIMEOUT = 15
ASSET = re.compile(r'/assets/[A-Za-z0-9_-]+\.(js|css|woff2|svg|png|ico)\Z')


def allowed_path(path):
    return path in ('/photoframe', '/photoframe/', '/api/photoframe/time') or ASSET.fullmatch(path) is not None


def read_upstream(path):
    target = urlsplit(UPSTREAM)
    connection = HTTPConnection(target.hostname, target.port, timeout=UPSTREAM_TIMEOUT)
    expired = threading.Event()
    upstream_socket = None

    def cancel():
        expired.set()
        if upstream_socket is not None:
            try:
                upstream_socket.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass  # The normal cleanup may already have closed this socket.
            upstream_socket.close()

    deadline = threading.Timer(UPSTREAM_TIMEOUT, cancel)
    deadline.start()
    try:
        connection.connect()
        upstream_socket = connection.sock
        if expired.is_set():
            raise TimeoutError("Upstream deadline exceeded")
        # Fixed upstream, no client headers, proxy environment or redirect following.
        connection.request("GET", path, headers={
            "User-Agent": "PhotoframeGateway/1.0", "Accept-Encoding": "identity",
        })
        with connection.getresponse() as response:
            body = response.read(MAX_BODY + 1)
            if expired.is_set():
                raise TimeoutError("Upstream deadline exceeded")
            if response.length not in (None, 0):
                raise HTTPException("Incomplete upstream response")
            return response.status, body, response.getheader("Content-Type", "application/octet-stream"), response.getheader("Cache-Control", "no-store")
    finally:
        deadline.cancel()
        deadline.join()
        connection.close()
        if upstream_socket is not None:
            upstream_socket.close()


class Handler(BaseHTTPRequestHandler):
    server_version = 'PhotoframeGateway/1.0'
    sys_version = ''

    def setup(self):
        super().setup()
        self.connection.settimeout(CLIENT_TIMEOUT)

    def reply(self, status, body=b'', content_type='text/plain; charset=utf-8', cache='no-store'):
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', cache)
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(body)

    def do_GET(self):
        if ipaddress.ip_address(self.client_address[0]) not in LAN:
            return self.reply(403, b'Trusted LAN only\n')
        target = urlsplit(self.path)
        if target.scheme or target.netloc or target.fragment or len(self.path) > 2048 or not allowed_path(target.path):
            return self.reply(404, b'Not found\n')
        try:
            status, body, content_type, cache = read_upstream(self.path)
        except (HTTPException, TimeoutError, OSError):
            return self.reply(502, b'Upstream unavailable\n')
        if status != 200:
            return self.reply(404 if status == 404 else 502, b'Upstream unavailable\n')
        if len(body) > MAX_BODY:
            return self.reply(502, b'Upstream response too large\n')
        # Express has a catch-all HTML fallback; never serve it as a missing asset/API.
        if target.path.startswith(('/assets/', '/api/')) and 'text/html' in content_type.lower():
            return self.reply(404, b'Not found\n')
        return self.reply(status, body, content_type, cache)

    do_HEAD = do_GET

    def blocked(self):
        self.close_connection = True
        return self.reply(405, b'Read-only gateway\n')

    do_POST = do_PUT = do_PATCH = do_DELETE = do_OPTIONS = do_TRACE = do_CONNECT = blocked


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--host', default='192.168.68.126')
    parser.add_argument('--port', type=int, default=8080)
    args = parser.parse_args()
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    server.serve_forever()
