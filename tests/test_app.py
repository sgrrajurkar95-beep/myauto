import io
import smtplib
import time

import pytest
from openpyxl import Workbook

import app as app_module
from mailer import contacts, email_builder, sender

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64


class FakeSMTP:
    def __init__(self, sent, refuse=()):
        self.sent, self.refuse = sent, refuse

    def send_message(self, msg):
        if msg["To"].split("<")[-1].rstrip(">") in self.refuse:
            raise smtplib.SMTPRecipientsRefused({msg["To"]: (550, b"No such user")})
        self.sent.append(msg)

    def quit(self):
        pass


@pytest.fixture
def ctx(tmp_path, monkeypatch):
    sent, refuse = [], set()
    monkeypatch.setattr(sender, "connect", lambda cfg, pw, timeout=30: FakeSMTP(sent, refuse))
    application = app_module.create_app(str(tmp_path / "data"))
    client = application.test_client()
    client.get("/")
    with client.session_transaction() as s:
        token = s["csrf"]

    def post(path, **kw):
        return client.post(path, headers={"X-CSRF-Token": token}, **kw)

    return type("Ctx", (), {"client": client, "post": staticmethod(post), "sent": sent,
                            "refuse": refuse, "data": tmp_path / "data"})


def configure(ctx, **limits):
    r = ctx.post("/api/settings", json={
        "smtp": {"host": "smtp.example.com", "port": 587, "security": "starttls",
                 "username": "shop@example.com", "password": "s3cret!", "from_name": "My Shop"},
        "limits": {"per_hour": 100, "per_day": 500, "delay_seconds": 0, **limits},
    })
    assert r.status_code == 200, r.json


def wait_job(ctx):
    for _ in range(100):
        job = ctx.client.get("/api/job").json["job"]
        if job["state"] != "running":
            return job
        time.sleep(0.05)
    raise AssertionError("job did not finish")


DESIGN = {"blocks": [
    {"type": "heading", "text": "Hi {{name}}"},
    {"type": "text", "text": "Big **sale** <script>alert(1)</script>"},
    {"type": "button", "text": "Shop", "url": "https://shop.example.com"},
]}


# --- parsing ---------------------------------------------------------------
def test_parse_text_formats():
    found, invalid = contacts.parse_text(
        "a@x.com\nBob <B@X.com>\nc@x.com, Carol\nDave, d@x.com\nnot-an-email\na@x.com\ne@x.com; f@x.com"
    )
    assert found == [("a@x.com", ""), ("b@x.com", "Bob"), ("c@x.com", "Carol"),
                     ("d@x.com", "Dave"), ("e@x.com", ""), ("f@x.com", "")]
    assert invalid == ["not-an-email"]


def test_parse_csv_with_header_and_semicolons():
    data = "Name;E-mail Address;City\nJane;jane@x.com;Paris\nBad;nope;Rome\n".encode()
    found, invalid = contacts.parse_file("list.csv", data)
    assert found == [("jane@x.com", "Jane")]
    assert invalid == ["nope"]


def test_parse_csv_without_header():
    found, _ = contacts.parse_file("list.csv", b"jane@x.com,Jane\njohn@x.com,John\n")
    assert [e for e, _ in found] == ["jane@x.com", "john@x.com"]


def test_parse_xlsx_first_last_name():
    wb = Workbook()
    ws = wb.active
    ws.append(["First Name", "Last Name", "Email"])
    ws.append(["Jane", "Doe", "jane@x.com"])
    ws.append([None, None, None])
    buf = io.BytesIO()
    wb.save(buf)
    found, _ = contacts.parse_file("c.xlsx", buf.getvalue())
    assert found == [("jane@x.com", "Jane Doe")]


# --- rendering ---------------------------------------------------------------
def test_render_escapes_and_personalises():
    html, text = email_builder.render(DESIGN, name="<Ann>")
    assert "<script>" not in html and "&lt;script&gt;" in html
    assert "Hi &lt;Ann&gt;" in html
    assert "<strong>sale</strong>" in html
    assert 'href="https://shop.example.com"' in html
    assert "Shop: https://shop.example.com" in text


def test_render_rejects_unsafe_links():
    html, _ = email_builder.render({"blocks": [{"type": "button", "text": "x", "url": "javascript:alert(1)"}]})
    assert "javascript:" not in html
    assert email_builder.safe_url("shop.com/sale") == "https://shop.com/sale"
    assert email_builder.safe_url("me@shop.com") == "mailto:me@shop.com"


# --- app ---------------------------------------------------------------------
def test_csrf_required(ctx):
    r = ctx.client.post("/api/contacts/manual", json={"text": "a@x.com"})
    assert r.status_code == 403


def test_password_encrypted_and_never_returned(ctx):
    configure(ctx)
    db_bytes = (ctx.data / "mailer.db").read_bytes()
    assert b"s3cret!" not in db_bytes
    s = ctx.client.get("/api/settings").json
    assert s["smtp"]["has_password"] is True
    assert "password" not in s["smtp"]
    # Saving again with a blank password keeps the old one.
    ctx.post("/api/settings", json={"smtp": {"host": "smtp2.example.com", "password": ""}})
    assert ctx.client.get("/api/settings").json["smtp"]["has_password"] is True


def test_contacts_import_and_manual(ctx):
    r = ctx.post("/api/contacts/import", data={"file": (io.BytesIO(b"email,name\na@x.com,A\nb@x.com,B\n"), "c.csv")})
    assert r.json["added"] == 2
    r = ctx.post("/api/contacts/manual", json={"text": "a@x.com\nc@x.com"})
    assert r.json == {"added": 1, "duplicates": 1, "invalid": []}
    assert len(ctx.client.get("/api/contacts").json["contacts"]) == 3


def test_image_upload_validation(ctx):
    r = ctx.post("/api/upload", data={"image": (io.BytesIO(b"<svg></svg>"), "x.svg")})
    assert r.status_code == 400
    r = ctx.post("/api/upload", data={"image": (io.BytesIO(PNG), "x.png")})
    assert r.status_code == 200
    assert ctx.client.get(r.json["url"]).status_code == 200
    assert ctx.client.get("/uploads/..%2Fmailer.db").status_code == 404


def test_send_campaign_individually_with_inline_image(ctx):
    configure(ctx)
    ctx.post("/api/contacts/manual", json={"text": "a@x.com, Ann\nb@x.com, Ben\nbad@x.com"})
    ctx.refuse.add("bad@x.com")
    src = ctx.post("/api/upload", data={"image": (io.BytesIO(PNG), "x.png")}).json["src"]
    design = {"blocks": DESIGN["blocks"] + [{"type": "image", "src": src, "link": "https://x.com"}]}
    r = ctx.post("/api/send", json={"subject": "Sale for {{name}}", "design": design})
    assert r.status_code == 200, r.json
    job = wait_job(ctx)
    assert job["state"] == "done" and job["sent"] == 2 and job["failed"] == 1
    subjects = sorted(m["Subject"] for m in ctx.sent)
    assert subjects == ["Sale for Ann", "Sale for Ben"]
    msg = ctx.sent[0]
    assert len(msg.get_all("To")) == 1 and msg["Bcc"] is None
    assert msg["List-Unsubscribe"] == "<mailto:shop@example.com?subject=Unsubscribe>"
    raw = msg.as_string()
    assert f"cid:{email_builder.cid_for(src)}" in raw and "Content-ID:" in raw
    camp = ctx.client.get("/api/campaigns").json["campaigns"][0]
    assert (camp["sent"], camp["failed"], camp["pending"]) == (2, 1, 0)


def test_sending_limit_pauses_and_resumes(ctx):
    configure(ctx, per_hour=2)
    ctx.post("/api/contacts/manual", json={"text": "a@x.com\nb@x.com\nc@x.com"})
    ctx.post("/api/send", json={"subject": "Hi", "design": DESIGN})
    job = wait_job(ctx)
    assert job["state"] == "limit" and job["sent"] == 2
    cid = ctx.client.get("/api/campaigns").json["campaigns"][0]["id"]
    assert ctx.client.get("/api/campaigns").json["campaigns"][0]["pending"] == 1
    # Raise the limit and resume: only the remaining one is sent.
    configure(ctx, per_hour=10)
    assert ctx.post(f"/api/campaigns/{cid}/resume", json={}).status_code == 200
    job = wait_job(ctx)
    assert job["state"] == "done" and job["sent"] == 1
    assert len(ctx.sent) == 3


def test_send_requires_setup(ctx):
    ctx.post("/api/contacts/manual", json={"text": "a@x.com"})
    r = ctx.post("/api/send", json={"subject": "Hi", "design": DESIGN})
    assert r.status_code == 400 and "Settings" in r.json["error"]


def test_connect_saves_only_after_successful_login(ctx, monkeypatch):
    account = {"preset": "gmail", "host": "smtp.gmail.com", "port": "587", "security": "starttls",
               "username": "shop@gmail.com", "password": "abcd efgh ijkl mnop", "from_name": "My Shop"}
    logins = []

    def fail(cfg, pw, timeout=30):
        raise sender.SendError("Login failed")
    monkeypatch.setattr(sender, "connect", fail)
    r = ctx.post("/api/smtp/connect", json=account)
    assert r.status_code == 400 and "Login failed" in r.json["error"]
    assert not ctx.client.get("/api/settings").json["smtp"].get("host")

    def ok(cfg, pw, timeout=30):
        logins.append(pw)
        return FakeSMTP([])
    monkeypatch.setattr(sender, "connect", ok)
    assert ctx.post("/api/smtp/connect", json=account).status_code == 200
    assert logins == ["abcdefghijklmnop"]  # spaces removed from Gmail app passwords
    smtp = ctx.client.get("/api/settings").json["smtp"]
    assert smtp["host"] == "smtp.gmail.com" and smtp["has_password"] and smtp["from_name"] == "My Shop"

    assert ctx.post("/api/smtp/disconnect").status_code == 200
    assert ctx.client.get("/api/settings").json["smtp"] == {"has_password": False}


def test_presets_include_setup_help(ctx):
    presets = ctx.client.get("/api/settings").json["presets"]
    assert "gmail.com" in presets["gmail"]["domains"]
    assert all(p["steps"] for p in presets.values())


def test_login_when_app_password_set(tmp_path, monkeypatch):
    monkeypatch.setenv("MAILER_APP_PASSWORD", "letmein")
    client = app_module.create_app(str(tmp_path / "d")).test_client()
    assert client.get("/").status_code == 302
    assert client.get("/api/contacts").status_code == 401
    client.post("/login", data={"password": "letmein"})
    assert client.get("/").status_code == 200


def test_hosted_requires_app_password(tmp_path, monkeypatch):
    monkeypatch.setenv("RENDER", "true")
    monkeypatch.delenv("MAILER_APP_PASSWORD", raising=False)
    with pytest.raises(RuntimeError):
        app_module.create_app(str(tmp_path / "d"))
    monkeypatch.setenv("MAILER_APP_PASSWORD", "letmein")
    assert app_module.create_app(str(tmp_path / "d")).config["SESSION_COOKIE_SECURE"]
