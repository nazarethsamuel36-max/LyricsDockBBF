#!/usr/bin/env python3
"""Simple SPA-aware HTTP server for the built Worship Runtime app (dist/).

Note: For multi-device offline rooms over mixer Wi-Fi (with WebSocket sync and
LAN IP QR codes), use `node server/local-server.mjs` instead.
"""

from http.server import HTTPServer, SimpleHTTPRequestHandler
from pathlib import Path
from urllib.parse import urlparse
import os

ROOT_DIR = Path(__file__).resolve().parent
DIST_DIR = ROOT_DIR / "dist"


class CustomHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        serve_dir = DIST_DIR if (DIST_DIR / "index.html").exists() else ROOT_DIR
        super().__init__(*args, directory=str(serve_dir), **kwargs)

    def do_GET(self):
        parsed = urlparse(self.path)
        rel = parsed.path.lstrip("/")
        base = Path(self.directory)
        target = (base / rel).resolve()

        # Serve real files directly; fall back to index.html for SPA routes
        if not rel or (target.is_file() and str(target).startswith(str(base))):
            return super().do_GET()

        if not parsed.path.startswith(("/assets/", "/exports/")) and "." not in Path(rel).name:
            if (base / "index.html").exists():
                self.path = "/index.html"
                return super().do_GET()

        return super().do_GET()

    def end_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        super().end_headers()


def run_server(port=8000):
    server_address = ("0.0.0.0", port)
    httpd = HTTPServer(server_address, CustomHandler)
    print(f"Server running at http://localhost:{port}")
    print(f"View page: http://localhost:{port}/view")
    print(f"Controller page: http://localhost:{port}/controller")
    print("Press Ctrl+C to stop the server")
    httpd.serve_forever()


if __name__ == "__main__":
    run_server()
