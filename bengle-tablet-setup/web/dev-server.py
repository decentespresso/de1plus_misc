#!/usr/bin/env python3
"""Local test server for the Chrome version (http://127.0.0.1:8790/, this computer only).

Serves the page, and stands in for what decentespresso.com will provide later:
  /decaid/<file>    the latest Decaid release files from GitHub (GitHub's download server
                    doesn't let web pages read its files, so they pass through here)
  /decent-help.apk  the Decent Help app from ../help-app
  /wifi.conf        ../wifi.conf, so test runs can join Decent's Wi-Fi (localhost only)
"""
import http.server, os, urllib.request, time
HERE = os.path.dirname(os.path.abspath(__file__))
GH = "https://github.com/decentespresso/decaid/releases/latest/download/"
CACHE = {}

class H(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k): super().__init__(*a, directory=HERE, **k)
    def end_headers(self):
        self.send_header("Cache-Control", "no-store"); super().end_headers()
    def blob(self, data, ctype="application/octet-stream"):
        self.send_response(200); self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data))); self.end_headers(); self.wfile.write(data)
    def do_GET(self):
        p = self.path.split("?")[0]
        if p.startswith("/decaid/"):
            name = os.path.basename(p)
            if name not in ("decaid-android-latest.apk", "decaid-latest-SHA256SUMS.txt"): return self.send_error(404)
            hit = CACHE.get(name)
            if not hit or time.time() - hit[0] > 600:
                with urllib.request.urlopen(GH + name, timeout=120) as r: CACHE[name] = (time.time(), r.read())
            return self.blob(CACHE[name][1])
        if p == "/decent-help.apk":
            return self.blob(open(os.path.join(HERE, "..", "help-app", "decent-help.apk"), "rb").read())
        if p == "/wifi.conf":
            f = os.path.join(HERE, "..", "wifi.conf")
            return self.blob(open(f, "rb").read(), "text/plain") if os.path.exists(f) else self.send_error(404)
        return super().do_GET()

http.server.ThreadingHTTPServer(("127.0.0.1", 8790), H).serve_forever()
