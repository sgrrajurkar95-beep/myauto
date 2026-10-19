"""SMTP sending with sending-limit management.

Each recipient gets their own individual email (addresses are never exposed to
other recipients). Sending runs in a background thread, pauses between emails,
and stops cleanly when the hourly/daily limit is reached; the rest stay
"pending" and can be resumed later.
"""
import mimetypes
import os
import smtplib
import ssl
import threading

try:  # Python from python.org on macOS has no trusted CA list unless certifi is used.
    import certifi
except ImportError:
    certifi = None
from email.message import EmailMessage
from email.utils import formataddr, formatdate, make_msgid

from . import email_builder

PRESETS = {
    "gmail": {"label": "Gmail / Google Workspace", "host": "smtp.gmail.com", "port": 587, "security": "starttls",
              "per_day": 400, "per_hour": 100, "domains": ["gmail.com", "googlemail.com"],
              "password_label": "App password (16 letters)",
              "help_url": "https://myaccount.google.com/apppasswords",
              "steps": ["Turn on 2-Step Verification in your Google Account.",
                        "Open the App passwords page (button below) and create one called \"Mailer\".",
                        "Copy the 16-letter password and paste it here. Spaces don't matter."],
              "hint": "Use an App Password (Google Account > Security > 2-Step Verification > App passwords). "
                      "Free Gmail allows ~500/day, Workspace ~2,000/day."},
    "outlook": {"label": "Microsoft 365 / Outlook", "host": "smtp.office365.com", "port": 587, "security": "starttls",
                "per_day": 1000, "per_hour": 100, "domains": ["outlook.com", "hotmail.com", "live.com", "msn.com"],
                "password_label": "Password (or app password if you use 2FA)",
                "help_url": "https://learn.microsoft.com/exchange/clients-and-mobile-in-exchange-online/"
                            "authenticated-client-smtp-submission",
                "steps": ["Business accounts: ask your admin to enable \"Authenticated SMTP\" for your mailbox.",
                          "If you use two-step sign-in, create an app password in your Microsoft account.",
                          "Enter your full email address and that password here."],
                "hint": "SMTP AUTH must be enabled for the mailbox in Microsoft 365 admin. Limit ~10,000 recipients/day."},
    "zoho": {"label": "Zoho Mail", "host": "smtp.zoho.com", "port": 465, "security": "ssl",
             "per_day": 200, "per_hour": 50, "domains": ["zoho.com", "zohomail.com"],
             "password_label": "Password (or app-specific password)",
             "help_url": "https://accounts.zoho.com/home#security/app_password",
             "steps": ["If two-factor sign-in is on, create an app-specific password in Zoho Accounts.",
                       "Paid business plans: open Advanced and change the server to smtppro.zoho.com.",
                       "Enter your full email address and password here."],
             "hint": "Use smtppro.zoho.com for paid business plans. Generate an app password if 2FA is on."},
    "yahoo": {"label": "Yahoo Mail", "host": "smtp.mail.yahoo.com", "port": 465, "security": "ssl",
              "per_day": 200, "per_hour": 50, "domains": ["yahoo.com", "ymail.com", "rocketmail.com"],
              "password_label": "App password",
              "help_url": "https://login.yahoo.com/account/security/app-passwords",
              "steps": ["Open Yahoo Account Security (button below).",
                        "Choose \"Generate app password\" and name it \"Mailer\".",
                        "Paste that password here (your normal password will not work)."],
              "hint": "Requires an app password."},
    "custom": {"label": "Other (cPanel / hosting / custom)", "host": "", "port": 587, "security": "starttls",
               "per_day": 200, "per_hour": 50, "domains": [],
               "password_label": "Email password",
               "help_url": "",
               "steps": ["Use the same email address and password you use to log in to webmail.",
                         "The server is usually mail.yourdomain.com. We'll guess it from your email.",
                         "Not working? Ask your host for the SMTP server, port and hourly limit."],
               "hint": "Ask your host for the SMTP server, port and hourly sending limit (often mail.yourdomain.com)."},
}

DEFAULT_LIMITS = {"per_hour": 50, "per_day": 200, "delay_seconds": 3}


class SendError(Exception):
    pass


def connect(cfg, password, timeout=30):
    host, port = cfg.get("host", "").strip(), int(cfg.get("port") or 587)
    if not host:
        raise SendError("SMTP server is not configured.")
    security = cfg.get("security", "starttls")
    context = ssl.create_default_context(cafile=certifi.where() if certifi else None)
    try:
        if security == "ssl":
            server = smtplib.SMTP_SSL(host, port, timeout=timeout, context=context)
        else:
            server = smtplib.SMTP(host, port, timeout=timeout)
            server.ehlo()
            if security == "starttls":
                server.starttls(context=context)
                server.ehlo()
        if cfg.get("username"):
            server.login(cfg["username"], password or "")
        return server
    except smtplib.SMTPAuthenticationError as e:
        raise SendError(f"Login failed - check username and (app) password. Server said: {_msg(e)}") from e
    except (OSError, smtplib.SMTPException) as e:
        hint = ""
        if isinstance(e, (ssl.SSLError, ConnectionResetError, smtplib.SMTPServerDisconnected)):
            other = "SSL/TLS on port 465" if security != "ssl" else "STARTTLS on port 587"
            hint = (f" The secure connection was cut off. Try {other} instead, and check that no "
                    "VPN, antivirus 'email shield' or office/public Wi-Fi is blocking email.")
        raise SendError(f"Could not connect to {host}:{port} - {e}.{hint}") from e


def _msg(e):
    err = getattr(e, "smtp_error", b"")
    return err.decode(errors="replace") if isinstance(err, bytes) else str(err or e)


def build_message(cfg, subject, design, to_email, to_name, upload_dir, footer=""):
    html, text = email_builder.render(design, name=to_name, footer=footer)
    from_email = cfg.get("from_email") or cfg.get("username")
    msg = EmailMessage()
    msg["Subject"] = email_builder._personalise(subject, to_name)
    msg["From"] = formataddr((cfg.get("from_name") or "", from_email))
    msg["To"] = formataddr((to_name, to_email)) if to_name else to_email
    if cfg.get("reply_to"):
        msg["Reply-To"] = cfg["reply_to"]
    msg["Date"] = formatdate(localtime=True)
    msg["Message-ID"] = make_msgid(domain=from_email.split("@")[-1])
    # Lets mail apps show a one-click "Unsubscribe" that emails you; no tracking involved.
    msg["List-Unsubscribe"] = f"<mailto:{cfg.get('reply_to') or from_email}?subject=Unsubscribe>"
    msg.set_content(text)
    msg.add_alternative(html, subtype="html")
    html_part = msg.get_payload()[1]
    for name in dict.fromkeys(email_builder.image_names(design)):
        path = os.path.join(upload_dir, name)
        if not os.path.exists(path):
            continue
        ctype = mimetypes.guess_type(name)[0] or "image/png"
        maintype, subtype = ctype.split("/")
        with open(path, "rb") as f:
            html_part.add_related(f.read(), maintype, subtype,
                                  cid=f"<{email_builder.cid_for(name)}>", filename=name, disposition="inline")
    return msg


class SendJob:
    """One background sending run for a campaign."""

    def __init__(self, db, campaign_id, cfg, password, limits, upload_dir, footer):
        self.db, self.campaign_id = db, campaign_id
        self.cfg, self.password, self.limits = cfg, password, limits
        self.upload_dir, self.footer = upload_dir, footer
        self.state = "running"  # running | done | limit | stopped | error
        self.message = "Starting..."
        self.sent = self.failed = 0
        self.total = len(db.pending_recipients(campaign_id))
        self._stop = threading.Event()
        self.thread = threading.Thread(target=self._run, daemon=True)

    def start(self):
        self.thread.start()
        return self

    def stop(self):
        self._stop.set()

    def status(self):
        return {"campaign_id": self.campaign_id, "state": self.state, "message": self.message,
                "sent": self.sent, "failed": self.failed, "total": self.total}

    def quota_left(self):
        return quota_left(self.db, self.limits)

    def _run(self):
        server = None
        try:
            campaign = self.db.get_campaign(self.campaign_id)
            for r in self.db.pending_recipients(self.campaign_id):
                if self._stop.is_set():
                    self.state, self.message = "stopped", "Stopped. Remaining emails are saved - you can resume later."
                    return
                if self.quota_left() <= 0:
                    self.state = "limit"
                    self.message = ("Sending limit reached. Remaining emails are saved - "
                                    "resume from the Send page after the limit resets.")
                    return
                if server is None:
                    self.message = "Connecting to SMTP server..."
                    server = connect(self.cfg, self.password)
                msg = build_message(self.cfg, campaign["subject"], campaign["design"],
                                    r["email"], r["name"], self.upload_dir, self.footer)
                server = self._send_one(server, msg, r)
                if server is None:
                    return
                self.message = f"Sent {self.sent} of {self.total}"
                if self._stop.wait(float(self.limits.get("delay_seconds") or 0)):
                    continue  # loop top handles the stop
            self.state = "done"
            self.message = f"Finished: {self.sent} sent" + (f", {self.failed} failed" if self.failed else "") + "."
        except SendError as e:
            self.state, self.message = "error", str(e)
        except Exception as e:  # keep the UI informed instead of dying silently
            self.state, self.message = "error", f"Unexpected error: {e}"
        finally:
            if server is not None:
                try:
                    server.quit()
                except Exception:
                    pass

    def _send_one(self, server, msg, r):
        """Send one message. Returns the (possibly reconnected) server, or None to abort."""
        for attempt in (1, 2):
            try:
                server.send_message(msg)
                self.db.mark_recipient(r["id"], "sent")
                self.sent += 1
                return server
            except smtplib.SMTPRecipientsRefused as e:
                detail = "; ".join(_msg_from_tuple(v) for v in e.recipients.values())
                self.db.mark_recipient(r["id"], "failed", f"Address rejected: {detail}")
                self.failed += 1
                return server
            except (smtplib.SMTPServerDisconnected, ConnectionError, TimeoutError) as e:
                if attempt == 2:
                    self.state, self.message = "error", f"Lost connection to SMTP server: {e}. Remaining emails are saved."
                    return None
                server = connect(self.cfg, self.password)
            except smtplib.SMTPResponseException as e:
                # Sender refused / data errors usually mean the provider's own limit was hit.
                self.state = "error"
                self.message = (f"Server refused to send ({e.smtp_code}): {_msg(e)}. "
                                "This often means the provider's sending limit was reached. Remaining emails are saved.")
                return None
        return None


def _msg_from_tuple(v):
    code, text = v
    return f"{code} {text.decode(errors='replace') if isinstance(text, bytes) else text}"


def quota_left(db, limits):
    per_hour = int(limits.get("per_hour") or 0)
    per_day = int(limits.get("per_day") or 0)
    left = []
    if per_hour > 0:
        left.append(per_hour - db.sent_since("-1 hour"))
    if per_day > 0:
        left.append(per_day - db.sent_since("-1 day"))
    return max(0, min(left)) if left else 10**9


def send_test(cfg, password, to_email, subject, design, upload_dir, footer):
    msg = build_message(cfg, "[TEST] " + subject, design, to_email, "", upload_dir, footer)
    server = connect(cfg, password)
    try:
        server.send_message(msg)
    except smtplib.SMTPException as e:
        raise SendError(f"Test email failed: {e}") from e
    finally:
        try:
            server.quit()
        except Exception:
            pass
