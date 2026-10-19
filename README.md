# MyAuto · Email

**MyAuto** is a suite of simple business tools. **Email** is the first app; Analytics, a Task tracker and
WhatsApp automation are planned and already have a place in the sidebar (marked *Soon*).

Email is a small, private email marketing tool that sends through **your own business email account** (SMTP).
No tracking, no third-party services. It runs on your computer.

| Overview | Connect your email |
|---|---|
| ![Overview](docs/screenshots/overview.png) | ![Connect](docs/screenshots/connect-email.png) |
| **Write email** | **Review & send** |
| ![Write](docs/screenshots/write-email.png) | ![Send](docs/screenshots/review-send.png) |

## How it works (4 steps)

The **Overview** page shows your progress and the next step to take:

1. **Connect your email**: pick your provider (Gmail, Outlook, Zoho, Yahoo or Other), type your email and
   password, press **Connect & test**. The server settings are filled in for you, the login is tested before
   anything is saved, and safe sending limits are set for your provider. Step-by-step help for getting an
   app password is shown next to the form.
2. **Add contacts**: drag a CSV / Excel file onto the page, or paste addresses.
3. **Write email**: add blocks (heading, text, image, button, divider) and watch the live preview
   (desktop or mobile view).
4. **Review & send**: a checklist tells you if anything is missing. Send yourself a test, then send to everyone.

## What it does

- **Contacts**: import customers from a CSV or Excel (`.xlsx`) file, or type/paste them in.
  Invalid and duplicate addresses are skipped automatically. Untick anyone you want to skip for a send.
- **Email editor**: build the email from simple blocks: heading, text (`**bold**`, `*italic*`),
  uploaded images (optionally clickable), buttons with your own text, link and colour, and dividers.
  Set the subject line. Type `{{name}}` to insert each customer's name.
- **Preview**: live preview while you write, a full preview before sending, and a "send me a test" button.
- **Send**: one click sends to all selected contacts. Every customer receives their **own individual email**,
  so nobody sees anyone else's address. Images are embedded in the email, so no image hosting is needed.
- **Sending limits**: set a maximum per hour and per day plus a pause between emails. When a limit is
  reached, sending pauses and the remaining emails wait until you press **Resume**. Failed addresses are
  listed with the reason and can be retried.
- **Secure credentials**: your SMTP password is encrypted on disk (Fernet: AES + HMAC) and never shown again in the app.

## Quick start

You need [Python 3.10+](https://www.python.org/downloads/).

- **Windows:** double-click `run.bat`
- **macOS / Linux:** open Terminal in the folder and run `sh run.sh`

Then open **http://127.0.0.1:5050** in your browser. The first screen asks you to connect your email account.

Manual alternative:

```bash
python -m venv .venv
.venv/bin/pip install -r requirements.txt      # Windows: .venv\Scripts\pip ...
.venv/bin/python app.py
```

## Put it online (Render)

The app is a Python server, so it needs a host that runs Python. Static hosts like Netlify can't run it.
The repo includes a `render.yaml`, so setting up [Render](https://render.com) is a one-time job:

1. Sign in at [render.com](https://render.com) with your GitHub account.
2. Open **Blueprints → New Blueprint Instance** and pick this repository.
3. When asked, type a **MAILER_APP_PASSWORD**. This is the password that protects your app. Pick a strong one.
4. Press **Apply**. After a few minutes you get a link like `https://myauto-email.onrender.com`.

After that, every push to the branch redeploys automatically. Notes:

- The blueprint uses the **Starter** plan (about $7/month) with a 1 GB disk at `/var/data`, so contacts,
  settings and your encrypted SMTP password survive restarts. On the free plan that data would be wiped.
- The app refuses to start on Render without `MAILER_APP_PASSWORD`, so nobody else can send email from your account.

## Connecting your email account

Open **Settings → Email account** and pick your provider; the server, port and suggested limits are filled in
for you. If you type a Gmail/Outlook/Yahoo/Zoho address under another provider, the app switches to the right
settings automatically. For "Other", the server is guessed as `mail.yourdomain.com`; you can change it under
**Advanced settings**.

| Provider | Server | Port / security | Notes |
|---|---|---|---|
| Gmail / Google Workspace | smtp.gmail.com | 587 STARTTLS | Needs an [App Password](https://myaccount.google.com/apppasswords) (2-Step Verification on). About 500/day on free Gmail, 2,000/day on Workspace. |
| Microsoft 365 / Outlook | smtp.office365.com | 587 STARTTLS | "Authenticated SMTP" must be enabled for the mailbox. |
| Zoho Mail | smtp.zoho.com (smtppro.zoho.com on paid plans) | 465 SSL | Use an app-specific password if 2FA is on. |
| cPanel / web hosting | usually mail.yourdomain.com | 465 SSL or 587 | Ask your host for its hourly limit (often 100–500/hour). |

**Connect & test** only saves the account if the login works. Then send yourself a test email from the
*Review & send* page.

**Stay under your provider's limits.** Going over can get your account temporarily blocked. The defaults
are deliberately conservative.

## Good practice (and the law)

- Only email people who have agreed to hear from you (customers and opt-ins).
- Keep your business name, address and unsubscribe instructions in the **footer** (Settings). Each email
  also carries a standard `List-Unsubscribe` header, so mail apps show an "Unsubscribe" link that emails you.
- When someone asks to unsubscribe, delete them from your contacts (✕ next to their address).

## Where your data lives

Everything is stored in the `data/` folder next to the app (ignored by git):

- `mailer.db`: contacts, settings, send history
- `secret.key`: the encryption key for your SMTP password (owner-only permissions). Keep it private.
  If it's lost, just re-enter your SMTP password.
- `uploads/`: images you uploaded

To back up, copy the `data/` folder.

## Options (environment variables)

| Variable | Purpose |
|---|---|
| `MAILER_APP_PASSWORD` | Require a password to open the app. **Set this if anyone else can reach the machine.** |
| `MAILER_HOST` / `MAILER_PORT` | Listen address (default `127.0.0.1:5050`, i.e. only this computer). |
| `MAILER_DATA_DIR` | Where to keep data (default `./data`). |
| `MAILER_SECRET_KEY` | Supply your own Fernet key instead of `data/secret.key`. |

## Development

```bash
pip install -r requirements.txt pytest
pytest
```
