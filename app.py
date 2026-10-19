"""Simple SMTP email marketing tool.

Run:  python app.py      then open http://127.0.0.1:5050
"""
import hmac
import os
import secrets
import uuid
from functools import wraps

from flask import (Flask, abort, jsonify, redirect, render_template, request,
                   send_from_directory, session, url_for)

from mailer import contacts as contact_parser
from mailer import email_builder, sender
from mailer.crypto import SecretBox, load_or_create_key
from mailer.db import Database

MAX_IMAGE_BYTES = 5 * 1024 * 1024
IMAGE_SIGNATURES = {
    b"\x89PNG\r\n\x1a\n": "png",
    b"\xff\xd8\xff": "jpg",
    b"GIF87a": "gif",
    b"GIF89a": "gif",
}

DEFAULT_DESIGN = {
    "accent": "#2563eb",
    "blocks": [
        {"type": "heading", "text": "Hello {{name}}!", "align": "left"},
        {"type": "text", "text": "Write your message here. Use **bold** or *italic* for emphasis.", "align": "left"},
        {"type": "button", "text": "Shop now", "url": "https://example.com", "color": "#2563eb", "align": "left"},
    ],
}
DEFAULT_FOOTER = ("You are receiving this email because you are a customer of ours.\n"
                  "To stop receiving these emails, simply reply with \"Unsubscribe\".")


def create_app(data_dir=None):
    data_dir = os.path.abspath(data_dir or os.environ.get("MAILER_DATA_DIR") or "data")
    upload_dir = os.path.join(data_dir, "uploads")
    os.makedirs(upload_dir, exist_ok=True)
    os.chmod(data_dir, 0o700)

    app = Flask(__name__)
    app.config["MAX_CONTENT_LENGTH"] = 16 * 1024 * 1024
    app.config["SESSION_COOKIE_HTTPONLY"] = True
    app.config["SESSION_COOKIE_SAMESITE"] = "Strict"
    key = load_or_create_key(data_dir)
    app.secret_key = key
    box = SecretBox(key)
    db = Database(os.path.join(data_dir, "mailer.db"))
    app_password = os.environ.get("MAILER_APP_PASSWORD", "")
    if os.environ.get("RENDER"):  # hosted on the internet: never run without a login, cookies over HTTPS only
        if not app_password:
            raise RuntimeError("Set MAILER_APP_PASSWORD in the Render dashboard before starting the app.")
        app.config["SESSION_COOKIE_SECURE"] = True
    state = {"job": None}

    # --- security: optional login + CSRF protection ----------------------
    @app.before_request
    def protect():
        if app_password and not session.get("auth") and request.endpoint not in ("login", "static"):
            if request.path.startswith("/api/"):
                return jsonify(error="Not logged in"), 401
            return redirect(url_for("login"))
        if request.method == "POST" and request.endpoint != "login":
            token = request.headers.get("X-CSRF-Token", "")
            if not token or not hmac.compare_digest(token, session.get("csrf", "")):
                return jsonify(error="Session expired - please reload the page."), 403

    @app.after_request
    def headers(resp):
        resp.headers["X-Content-Type-Options"] = "nosniff"
        resp.headers["X-Frame-Options"] = "SAMEORIGIN"
        resp.headers["Referrer-Policy"] = "no-referrer"
        return resp

    @app.route("/login", methods=["GET", "POST"])
    def login():
        error = ""
        if request.method == "POST":
            if hmac.compare_digest(request.form.get("password", ""), app_password):
                session["auth"] = True
                return redirect(url_for("index"))
            error = "Wrong password."
        return render_template("login.html", error=error)

    @app.route("/logout")
    def logout():
        session.clear()
        return redirect(url_for("index"))

    @app.route("/")
    def index():
        session.setdefault("csrf", secrets.token_urlsafe(32))
        return render_template("index.html", csrf=session["csrf"], show_logout=bool(app_password))

    # --- helpers -----------------------------------------------------------
    def smtp_config():
        return db.get_setting("smtp", {})

    def smtp_password(cfg=None):
        cfg = cfg if cfg is not None else smtp_config()
        return box.decrypt(cfg["password"]) if cfg.get("password") else ""

    def limits():
        return {**sender.DEFAULT_LIMITS, **db.get_setting("limits", {})}

    def footer():
        return db.get_setting("footer", DEFAULT_FOOTER)

    def body():
        return request.get_json(silent=True) or {}

    def job_running():
        job = state["job"]
        return job is not None and job.state == "running"

    # --- settings ------------------------------------------------------------
    @app.get("/api/settings")
    def get_settings():
        cfg = dict(smtp_config())
        cfg["has_password"] = bool(cfg.pop("password", ""))
        lim = limits()
        return jsonify(smtp=cfg, limits=lim, footer=footer(), presets=sender.PRESETS,
                       usage={"last_hour": db.sent_since("-1 hour"), "last_day": db.sent_since("-1 day"),
                              "left": sender.quota_left(db, lim)})

    def merged_smtp(data):
        """Saved SMTP config overlaid with submitted form values (password kept if blank)."""
        cfg = dict(smtp_config())
        for k in ("preset", "host", "security", "username", "from_email", "from_name", "reply_to"):
            if k in data:
                cfg[k] = str(data[k] or "").strip()
        if "port" in data:
            try:
                cfg["port"] = int(data["port"])
            except (TypeError, ValueError):
                raise ValueError("Port must be a number.")
        if cfg.get("security") not in ("ssl", "starttls", "none"):
            cfg["security"] = "starttls"
        if data.get("password"):
            password = str(data["password"])
            if cfg.get("preset") in ("gmail", "yahoo"):  # app passwords are shown with spaces but contain none
                password = "".join(password.split())
            cfg["password"] = box.encrypt(password)
        from_email = cfg.get("from_email") or cfg.get("username", "")
        if from_email and not contact_parser.is_valid_email(from_email):
            raise ValueError("'From' email address is not valid.")
        return cfg

    @app.post("/api/settings")
    def save_settings():
        data = body()
        try:
            if "smtp" in data:
                db.set_setting("smtp", merged_smtp(data["smtp"]))
            if "limits" in data:
                lim = {}
                for k in ("per_hour", "per_day"):
                    lim[k] = max(0, int(data["limits"].get(k) or 0))
                lim["delay_seconds"] = max(0.0, min(60.0, float(data["limits"].get("delay_seconds") or 0)))
                db.set_setting("limits", lim)
            if "footer" in data:
                db.set_setting("footer", str(data["footer"])[:2000])
        except (TypeError, ValueError) as e:
            return jsonify(error=str(e) or "Invalid value."), 400
        return jsonify(ok=True)

    @app.post("/api/smtp/test")
    def test_smtp():
        try:
            cfg = merged_smtp(body())
            server = sender.connect(cfg, smtp_password(cfg), timeout=15)
            server.quit()
        except (ValueError, sender.SendError) as e:
            return jsonify(error=str(e)), 400
        return jsonify(ok=True, message="Connection and login successful.")

    @app.post("/api/smtp/connect")
    def connect_smtp():
        """Test the submitted account and save it only if the login works."""
        try:
            cfg = merged_smtp(body())
            if not cfg.get("host"):
                raise ValueError("Enter your SMTP server (open Advanced settings).")
            server = sender.connect(cfg, smtp_password(cfg), timeout=15)
            server.quit()
        except (ValueError, sender.SendError) as e:
            return jsonify(error=str(e)), 400
        db.set_setting("smtp", cfg)
        return jsonify(ok=True, message="Connected! Your email account is ready to send.")

    @app.post("/api/smtp/disconnect")
    def disconnect_smtp():
        db.set_setting("smtp", {})
        return jsonify(ok=True)

    # --- contacts ------------------------------------------------------------
    @app.get("/api/contacts")
    def list_contacts():
        return jsonify(contacts=db.list_contacts())

    @app.post("/api/contacts/manual")
    def add_manual():
        found, invalid = contact_parser.parse_text(body().get("text", ""))
        added = db.add_contacts(found)
        return jsonify(added=added, duplicates=len(found) - added, invalid=invalid[:50])

    @app.post("/api/contacts/import")
    def import_contacts():
        f = request.files.get("file")
        if not f or not f.filename:
            return jsonify(error="Choose a CSV or Excel (.xlsx) file."), 400
        try:
            found, invalid = contact_parser.parse_file(f.filename, f.read())
        except ValueError as e:
            return jsonify(error=str(e)), 400
        except Exception:
            return jsonify(error="Could not read that file. Save it as .csv or .xlsx and try again."), 400
        if not found:
            return jsonify(error="No email addresses found in that file."), 400
        added = db.add_contacts(found)
        return jsonify(added=added, duplicates=len(found) - added, invalid=invalid[:50])

    @app.post("/api/contacts/delete")
    def delete_contacts():
        data = body()
        if data.get("all"):
            db.delete_all_contacts()
        else:
            db.delete_contacts([int(i) for i in data.get("ids", [])])
        return jsonify(ok=True)

    @app.get("/api/contacts/sample.csv")
    def sample_csv():
        return app.response_class("email,name\njane@example.com,Jane Doe\njohn@example.com,John Smith\n",
                                  mimetype="text/csv",
                                  headers={"Content-Disposition": "attachment; filename=contacts-sample.csv"})

    # --- email design --------------------------------------------------------
    @app.get("/api/draft")
    def get_draft():
        return jsonify(db.get_setting("draft", {"subject": "", "design": DEFAULT_DESIGN}))

    @app.post("/api/draft")
    def save_draft():
        data = body()
        db.set_setting("draft", {"subject": str(data.get("subject", ""))[:300],
                                 "design": data.get("design") or DEFAULT_DESIGN})
        return jsonify(ok=True)

    @app.post("/api/upload")
    def upload_image():
        f = request.files.get("image")
        if not f:
            return jsonify(error="No image received."), 400
        data = f.read(MAX_IMAGE_BYTES + 1)
        if len(data) > MAX_IMAGE_BYTES:
            return jsonify(error="Image is too large (max 5 MB). Large images also hurt deliverability."), 400
        ext = next((e for sig, e in IMAGE_SIGNATURES.items() if data.startswith(sig)), None)
        if ext is None and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
            ext = "webp"
        if ext is None:
            return jsonify(error="Please upload a PNG, JPG, GIF or WebP image."), 400
        name = f"{uuid.uuid4().hex}.{ext}"
        with open(os.path.join(upload_dir, name), "wb") as out:
            out.write(data)
        return jsonify(src=name, url=url_for("uploaded", name=name))

    @app.get("/uploads/<name>")
    def uploaded(name):
        if not email_builder.UPLOAD_NAME_RE.match(name):
            abort(404)
        return send_from_directory(upload_dir, name)

    @app.post("/api/preview")
    def preview():
        data = body()
        html, _ = email_builder.render(data.get("design") or {}, name=data.get("name", "Jane"),
                                       image_url=lambda f: url_for("uploaded", name=f), footer=footer())
        return jsonify(html=html, subject=email_builder._personalise(data.get("subject", ""), data.get("name", "Jane")))

    # --- sending -------------------------------------------------------------
    def check_ready(subject, design):
        cfg = smtp_config()
        if not cfg.get("host") or not (cfg.get("from_email") or cfg.get("username")):
            return "Set up your SMTP email account in Settings first."
        if cfg.get("username") and not smtp_password(cfg):
            return "SMTP password is missing - enter it again in Settings."
        if not subject.strip():
            return "Please add an email subject."
        if not any(b.get("type") in ("text", "heading", "image", "button") for b in design.get("blocks", [])):
            return "Your email is empty."
        return None

    @app.post("/api/send-test")
    def send_test():
        data = body()
        to = str(data.get("to", "")).strip()
        if not contact_parser.is_valid_email(to):
            return jsonify(error="Enter a valid email address for the test."), 400
        subject, design = data.get("subject", ""), data.get("design") or {}
        error = check_ready(subject, design)
        if error:
            return jsonify(error=error), 400
        try:
            sender.send_test(smtp_config(), smtp_password(), to, subject, design, upload_dir, footer())
        except sender.SendError as e:
            return jsonify(error=str(e)), 400
        return jsonify(ok=True, message=f"Test email sent to {to}.")

    def start_job(cid):
        cfg = smtp_config()
        state["job"] = sender.SendJob(db, cid, cfg, smtp_password(cfg), limits(), upload_dir, footer()).start()

    @app.post("/api/send")
    def send():
        if job_running():
            return jsonify(error="A send is already in progress."), 409
        data = body()
        subject, design = str(data.get("subject", "")), data.get("design") or {}
        error = check_ready(subject, design)
        if error:
            return jsonify(error=error), 400
        everyone = db.list_contacts()
        ids = data.get("contact_ids")
        if ids is not None:
            wanted = {int(i) for i in ids}
            everyone = [c for c in everyone if c["id"] in wanted]
        if not everyone:
            return jsonify(error="No recipients selected."), 400
        db.set_setting("draft", {"subject": subject, "design": design})
        cid = db.create_campaign(subject, design, everyone)
        start_job(cid)
        return jsonify(ok=True, campaign_id=cid)

    @app.get("/api/job")
    def job_status():
        job = state["job"]
        lim = limits()
        return jsonify(job=job.status() if job else None, quota_left=sender.quota_left(db, lim))

    @app.post("/api/job/stop")
    def job_stop():
        if job_running():
            state["job"].stop()
        return jsonify(ok=True)

    @app.get("/api/campaigns")
    def campaigns():
        return jsonify(campaigns=db.list_campaigns())

    @app.post("/api/campaigns/<int:cid>/resume")
    def resume(cid):
        if job_running():
            return jsonify(error="A send is already in progress."), 409
        if not db.get_campaign(cid):
            abort(404)
        if body().get("retry_failed"):
            db.retry_failed(cid)
        if not db.pending_recipients(cid):
            return jsonify(error="Nothing left to send for this campaign."), 400
        start_job(cid)
        return jsonify(ok=True)

    @app.get("/api/campaigns/<int:cid>/failed")
    def failed(cid):
        return jsonify(failed=db.failed_recipients(cid))

    @app.errorhandler(413)
    def too_large(_):
        return jsonify(error="File is too large (max 16 MB)."), 413

    return app


if __name__ == "__main__":
    host = os.environ.get("MAILER_HOST", "127.0.0.1")
    port = int(os.environ.get("MAILER_PORT", "5050"))
    if host not in ("127.0.0.1", "localhost") and not os.environ.get("MAILER_APP_PASSWORD"):
        print("WARNING: listening on a network address without MAILER_APP_PASSWORD set - "
              "anyone who can reach this machine could send email from your account.")
    print(f"Open http://{'127.0.0.1' if host == '0.0.0.0' else host}:{port} in your browser")
    create_app().run(host=host, port=port, debug=False, threaded=True)
