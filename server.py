#!/usr/bin/env python3
import base64
import json
import mimetypes
import os
import re
import socket
import sys
import uuid
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

import database as db

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
STATIC_DIR = os.path.join(BASE_DIR, "static")
UPLOADS_DIR = os.path.join(STATIC_DIR, "uploads")
os.makedirs(UPLOADS_DIR, exist_ok=True)

DEFAULT_PORT = int(os.environ.get("PORT", "8080"))
COOKIE_NAME = "eo_staff_session"


def detect_lan_ip():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.settimeout(0.2)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        try:
            return socket.gethostbyname(socket.gethostname())
        except Exception:
            return "127.0.0.1"


class SteakhouseHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        sys.stdout.write(f"[HTTP] {self.address_string()} - {fmt % args}\n")
        sys.stdout.flush()

    def get_session_token(self):
        raw_cookie = self.headers.get("Cookie", "")
        if not raw_cookie:
            return None
        cookie = SimpleCookie()
        try:
            cookie.load(raw_cookie)
        except Exception:
            return None
        morsel = cookie.get(COOKIE_NAME)
        return morsel.value if morsel else None

    def make_cookie_header(self, token, max_age):
        return f"{COOKIE_NAME}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={int(max_age)}"

    def send_json(self, data, status=200, extra_headers=None):
        body = json.dumps(data).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if extra_headers:
            for k, v in extra_headers:
                self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def require_staff_auth(self, touch=True):
        token = self.get_session_token()
        sess = db.validate_session(token, touch=touch)
        if not sess:
            headers = [("Set-Cookie", self.make_cookie_header("", 0))] if token else None
            self.send_json(
                {"error": "Authentication required", "code": "AUTH_REQUIRED"},
                status=401,
                extra_headers=headers,
            )
            return None, None
        refresh_headers = (
            [("Set-Cookie", self.make_cookie_header(token, db.SESSION_TIMEOUT_SECONDS))]
            if touch
            else None
        )
        return sess, refresh_headers

    def is_background_poll(self):
        return self.headers.get("X-Background-Poll", "") == "1"

    def read_json_body(self):
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0:
            return {}
        if length > 8 * 1024 * 1024:
            raise ValueError("Payload too large")
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def serve_file(self, filepath):
        if not os.path.isfile(filepath):
            self.send_json({"error": "Not found"}, 404)
            return
        ctype, _ = mimetypes.guess_type(filepath)
        if not ctype:
            ctype = "application/octet-stream"
        with open(filepath, "rb") as f:
            data = f.read()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
        qs = parse_qs(parsed.query)

        # Page routes
        if path in ("/", "/order", "/order/"):
            return self.serve_file(os.path.join(STATIC_DIR, "index.html"))
        if path in ("/staff", "/staff/", "/kitchen", "/admin"):
            return self.serve_file(os.path.join(STATIC_DIR, "staff.html"))

        # Static files
        if path.startswith("/static/"):
            rel = path[len("/static/"):]
            safe_path = os.path.normpath(os.path.join(STATIC_DIR, rel))
            if not safe_path.startswith(STATIC_DIR):
                return self.send_json({"error": "Forbidden"}, 403)
            return self.serve_file(safe_path)

        # API GET endpoints
        try:
            # Staff session check (does not slide inactivity timer)
            if path == "/api/staff/session":
                token = self.get_session_token()
                sess = db.validate_session(token, touch=False)
                if not sess:
                    headers = [("Set-Cookie", self.make_cookie_header("", 0))] if token else None
                    return self.send_json(
                        {
                            "authenticated": False,
                            "timeout_seconds": db.SESSION_TIMEOUT_SECONDS,
                        },
                        extra_headers=headers,
                    )
                return self.send_json(
                    {
                        "authenticated": True,
                        "username": sess["username"],
                        "expires_in": sess["expires_in"],
                        "timeout_seconds": db.SESSION_TIMEOUT_SECONDS,
                    }
                )

            # Public customer endpoints
            if path == "/api/config":
                cfg = db.get_settings()
                port = self.server.server_port
                lan_ip = detect_lan_ip()
                cfg["detected_lan_url"] = f"http://{lan_ip}:{port}"
                cfg["local_url"] = f"http://localhost:{port}"
                return self.send_json(cfg)

            if path == "/api/menu":
                return self.send_json(db.get_full_menu())

            if path == "/api/tables":
                return self.send_json({"tables": db.get_tables()})

            m = re.match(r"^/api/orders/(\d+)$", path)
            if m:
                order = db.get_order(int(m.group(1)))
                if not order:
                    return self.send_json({"error": "Order not found"}, 404)
                return self.send_json(order)

            # Staff-protected GET endpoints
            if path == "/api/orders":
                touch = not self.is_background_poll()
                sess, hdrs = self.require_staff_auth(touch=touch)
                if not sess:
                    return
                status = qs.get("status", [None])[0]
                mode = qs.get("mode", [None])[0]
                return self.send_json(
                    {"orders": db.get_orders(status=status, mode=mode)},
                    extra_headers=hdrs,
                )

            if path == "/api/stats":
                touch = not self.is_background_poll()
                sess, hdrs = self.require_staff_auth(touch=touch)
                if not sess:
                    return
                return self.send_json(db.get_stats(), extra_headers=hdrs)

            return self.send_json({"error": "Endpoint not found"}, 404)
        except Exception as e:
            return self.send_json({"error": str(e)}, 500)

    def do_POST(self):
        parsed = urlparse(self.path)
        path = parsed.path

        try:
            body = self.read_json_body()

            # Staff auth endpoints
            if path == "/api/staff/login":
                username = body.get("username", "")
                password = body.get("password", "")
                sess = db.authenticate_staff(username, password)
                if not sess:
                    return self.send_json({"error": "Invalid username or password"}, 401)
                hdrs = [("Set-Cookie", self.make_cookie_header(sess["token"], db.SESSION_TIMEOUT_SECONDS))]
                return self.send_json(
                    {
                        "authenticated": True,
                        "username": sess["username"],
                        "expires_in": sess["expires_in"],
                        "timeout_seconds": db.SESSION_TIMEOUT_SECONDS,
                    },
                    extra_headers=hdrs,
                )

            if path == "/api/staff/logout":
                token = self.get_session_token()
                db.delete_session(token)
                hdrs = [("Set-Cookie", self.make_cookie_header("", 0))]
                return self.send_json({"ok": True}, extra_headers=hdrs)

            if path == "/api/staff/ping":
                sess, hdrs = self.require_staff_auth(touch=True)
                if not sess:
                    return
                return self.send_json(
                    {
                        "ok": True,
                        "username": sess["username"],
                        "expires_in": sess["expires_in"],
                    },
                    extra_headers=hdrs,
                )

            # Public customer order creation
            if path == "/api/orders":
                order = db.create_order(body)
                return self.send_json(order, 201)

            # All other POST endpoints require staff auth
            sess, hdrs = self.require_staff_auth(touch=True)
            if not sess:
                return

            if path == "/api/categories":
                if not body.get("name", "").strip():
                    return self.send_json({"error": "Category name is required"}, 400, extra_headers=hdrs)
                cat = db.create_category(
                    body["name"], body.get("description", ""), body.get("sort_order")
                )
                return self.send_json(cat, 201, extra_headers=hdrs)

            if path == "/api/items":
                if not body.get("name", "").strip() or body.get("category_id") is None:
                    return self.send_json({"error": "Name and category_id are required"}, 400, extra_headers=hdrs)
                item = db.create_menu_item(body)
                return self.send_json(item, 201, extra_headers=hdrs)

            if path == "/api/menu/reset":
                mode = body.get("mode", "steakhouse")
                db.reset_menu(mode=mode)
                return self.send_json(db.get_full_menu(), extra_headers=hdrs)

            if path == "/api/tables":
                if not body.get("label", "").strip():
                    return self.send_json({"error": "Table label is required"}, 400, extra_headers=hdrs)
                try:
                    t = db.create_table(
                        body["label"], body.get("seats", 4), body.get("zone", "Main Dining")
                    )
                    return self.send_json(t, 201, extra_headers=hdrs)
                except Exception:
                    return self.send_json({"error": "A table with that label already exists"}, 409, extra_headers=hdrs)

            if path == "/api/upload":
                data_url = body.get("data_url", "")
                m = re.match(r"^data:image/(png|jpeg|jpg|webp|gif);base64,(.+)$", data_url, re.DOTALL)
                if not m:
                    return self.send_json({"error": "Invalid image data URL"}, 400, extra_headers=hdrs)
                ext = m.group(1).replace("jpeg", "jpg")
                raw = base64.b64decode(m.group(2))
                if len(raw) > 5 * 1024 * 1024:
                    return self.send_json({"error": "Image exceeds 5MB limit"}, 400, extra_headers=hdrs)
                filename = f"{uuid.uuid4().hex[:12]}.{ext}"
                out_path = os.path.join(UPLOADS_DIR, filename)
                with open(out_path, "wb") as f:
                    f.write(raw)
                return self.send_json({"url": f"/static/uploads/{filename}"}, 201, extra_headers=hdrs)

            return self.send_json({"error": "Endpoint not found"}, 404, extra_headers=hdrs)
        except ValueError as e:
            return self.send_json({"error": str(e)}, 400)
        except Exception as e:
            return self.send_json({"error": str(e)}, 500)

    def do_PUT(self):
        parsed = urlparse(self.path)
        path = parsed.path

        sess, hdrs = self.require_staff_auth(touch=True)
        if not sess:
            return

        try:
            body = self.read_json_body()

            if path == "/api/staff/credentials":
                updated = db.update_staff_credentials(
                    current_password=body.get("current_password", ""),
                    new_username=body.get("new_username"),
                    new_password=body.get("new_password"),
                    current_token=self.get_session_token(),
                )
                return self.send_json(updated, extra_headers=hdrs)

            if path == "/api/config":
                return self.send_json(db.update_settings(body), extra_headers=hdrs)

            m = re.match(r"^/api/categories/(\d+)$", path)
            if m:
                updated = db.update_category(int(m.group(1)), body)
                if not updated:
                    return self.send_json({"error": "Category not found"}, 404, extra_headers=hdrs)
                return self.send_json(updated, extra_headers=hdrs)

            m = re.match(r"^/api/items/(\d+)$", path)
            if m:
                updated = db.update_menu_item(int(m.group(1)), body)
                if not updated:
                    return self.send_json({"error": "Item not found"}, 404, extra_headers=hdrs)
                return self.send_json(updated, extra_headers=hdrs)

            return self.send_json({"error": "Endpoint not found"}, 404, extra_headers=hdrs)
        except ValueError as e:
            return self.send_json({"error": str(e)}, 400, extra_headers=hdrs)
        except Exception as e:
            return self.send_json({"error": str(e)}, 500, extra_headers=hdrs)

    def do_PATCH(self):
        parsed = urlparse(self.path)
        path = parsed.path

        sess, hdrs = self.require_staff_auth(touch=True)
        if not sess:
            return

        try:
            body = self.read_json_body()

            m = re.match(r"^/api/items/(\d+)/availability$", path)
            if m:
                updated = db.set_item_availability(
                    int(m.group(1)), bool(body.get("is_available", True))
                )
                if not updated:
                    return self.send_json({"error": "Item not found"}, 404, extra_headers=hdrs)
                return self.send_json(updated, extra_headers=hdrs)

            m = re.match(r"^/api/orders/(\d+)/status$", path)
            if m:
                status = body.get("status", "")
                updated = db.update_order_status(int(m.group(1)), status)
                if not updated:
                    return self.send_json({"error": "Order not found"}, 404, extra_headers=hdrs)
                return self.send_json(updated, extra_headers=hdrs)

            return self.send_json({"error": "Endpoint not found"}, 404, extra_headers=hdrs)
        except ValueError as e:
            return self.send_json({"error": str(e)}, 400, extra_headers=hdrs)
        except Exception as e:
            return self.send_json({"error": str(e)}, 500, extra_headers=hdrs)

    def do_DELETE(self):
        parsed = urlparse(self.path)
        path = parsed.path

        sess, hdrs = self.require_staff_auth(touch=True)
        if not sess:
            return

        try:
            m = re.match(r"^/api/categories/(\d+)$", path)
            if m:
                ok = db.delete_category(int(m.group(1)))
                return self.send_json({"deleted": ok}, 200 if ok else 404, extra_headers=hdrs)

            m = re.match(r"^/api/items/(\d+)$", path)
            if m:
                ok = db.delete_menu_item(int(m.group(1)))
                return self.send_json({"deleted": ok}, 200 if ok else 404, extra_headers=hdrs)

            m = re.match(r"^/api/tables/(\d+)$", path)
            if m:
                ok = db.delete_table(int(m.group(1)))
                return self.send_json({"deleted": ok}, 200 if ok else 404, extra_headers=hdrs)

            return self.send_json({"error": "Endpoint not found"}, 404, extra_headers=hdrs)
        except Exception as e:
            return self.send_json({"error": str(e)}, 500, extra_headers=hdrs)


def main():
    db.init_db()
    port = DEFAULT_PORT
    if len(sys.argv) > 1:
        try:
            port = int(sys.argv[1])
        except ValueError:
            pass
    host = os.environ.get("HOST", "0.0.0.0")
    server = ThreadingHTTPServer((host, port), SteakhouseHandler)
    lan_ip = detect_lan_ip()
    print(f"Ember & Oak Steakhouse Server running:")
    print(f"  Customer Menu:  http://localhost:{port}/")
    print(f"  Staff Portal:   http://localhost:{port}/staff")
    print(f"  LAN (for QR):   http://{lan_ip}:{port}/")
    sys.stdout.flush()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down server...")
        server.server_close()


if __name__ == "__main__":
    main()
