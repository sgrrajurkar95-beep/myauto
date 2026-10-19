# MyAuto · Email

**MyAuto** is a suite of simple business tools. **Email** is the first app; Analytics, a Task tracker and
WhatsApp automation are planned and already have a place in the sidebar (marked *Soon*).

Email is a small, private email marketing tool that sends through **your own business email account** (SMTP).
No tracking, no third-party services. It runs on **Netlify** (or on your own computer).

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
  uploaded images (max 4 MB, optionally clickable), buttons with your own text, link and colour, and dividers.
  Set the subject line. Type `{{name}}` to insert each customer's name.
- **Preview**: live preview while you write, a full preview before sending, and a "send me a test" button.
- **Send**: one click sends to all selected contacts. Every customer receives their **own individual email**,
  so nobody sees anyone else's address. Images are embedded in the email, so no image hosting is needed.
- **Sending limits**: set a maximum per hour and per day plus a pause between emails. When a limit is
  reached, sending pauses and the remaining emails wait until you press **Resume**. Failed addresses are
  listed with the reason and can be retried.
- **Secure credentials**: the app is behind a password, and your SMTP password is stored encrypted (AES-256-GCM)
  and never shown again in the app.

## Put it online (Netlify)

Netlify deploys automatically on every push to GitHub. One setting is required:

1. In Netlify open **Site configuration → Environment variables** and add
   **`MAILER_APP_PASSWORD`** with a strong password. This password protects your app; without it the app
   refuses to work, so nobody else can send email from your account.
2. Open **Deploys → Trigger deploy → Deploy site** (only needed the first time, after adding the variable).
3. Open your Netlify link, log in with that password and connect your email account.

How it runs on Netlify:

- The pages are in `public/`. The server is one Netlify Function (`netlify/functions/api.mjs`) and all data
  (contacts, settings, history, images) is saved in **Netlify Blobs**. Nothing else to set up.
- Netlify Functions only run for a few seconds at a time, so **the Review & send page sends a few emails at
  a time while it is open**. If you close it, sending pauses; it continues by itself the next time you open
  Review & send. Keep the page open for big sends.
- Every deploy first runs the tests (`npm test`); a failing test stops a broken version from going live.
- Changing `MAILER_APP_PASSWORD` logs everyone out, and you need to enter your SMTP password again
  (it is encrypted with a key made from the app password).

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

- **On Netlify:** in Netlify Blobs (store `myauto`), visible under your site's **Blobs** tab.
  The SMTP password is encrypted (AES-256-GCM) and never sent back to the browser.
- **On your computer:** in the `data/` folder next to the app (ignored by git). To back up, copy it.

## Run it on your own computer

You need [Node.js 20+](https://nodejs.org/).

- **Windows:** double-click `run.bat`
- **macOS / Linux:** run `sh run.sh`

Then open **http://127.0.0.1:5050**. Locally no login is needed unless you set `MAILER_APP_PASSWORD`.

| Variable | Purpose |
|---|---|
| `MAILER_APP_PASSWORD` | Password to open the app. **Required on Netlify.** |
| `MAILER_HOST` / `MAILER_PORT` | Local listen address (default `127.0.0.1:5050`). |
| `MAILER_DATA_DIR` | Local data folder (default `./data`). |

## Development

```bash
npm install
npm test        # unit + API tests
npm start       # local server
```

Code layout: `lib/app.mjs` (API routes), `lib/sender.mjs` (SMTP), `lib/email-builder.mjs` (email HTML),
`lib/contacts.mjs` (CSV/Excel/paste parsing), `lib/storage.mjs` (Netlify Blobs / files / memory).
