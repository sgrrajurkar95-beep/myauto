// SMTP provider settings and safe default sending limits.
export default {
  "presets": {
    "gmail": {
      "label": "Gmail / Google Workspace",
      "host": "smtp.gmail.com",
      "port": 587,
      "security": "starttls",
      "per_day": 400,
      "per_hour": 100,
      "domains": [
        "gmail.com",
        "googlemail.com"
      ],
      "password_label": "App password (16 letters)",
      "help_url": "https://myaccount.google.com/apppasswords",
      "steps": [
        "Turn on 2-Step Verification in your Google Account.",
        "Open the App passwords page (button below) and create one called \"Mailer\".",
        "Copy the 16-letter password and paste it here. Spaces don't matter."
      ],
      "hint": "Use an App Password (Google Account > Security > 2-Step Verification > App passwords). Free Gmail allows ~500/day, Workspace ~2,000/day."
    },
    "outlook": {
      "label": "Microsoft 365 / Outlook",
      "host": "smtp.office365.com",
      "port": 587,
      "security": "starttls",
      "per_day": 1000,
      "per_hour": 100,
      "domains": [
        "outlook.com",
        "hotmail.com",
        "live.com",
        "msn.com"
      ],
      "password_label": "Password (or app password if you use 2FA)",
      "help_url": "https://learn.microsoft.com/exchange/clients-and-mobile-in-exchange-online/authenticated-client-smtp-submission",
      "steps": [
        "Business accounts: ask your admin to enable \"Authenticated SMTP\" for your mailbox.",
        "If you use two-step sign-in, create an app password in your Microsoft account.",
        "Enter your full email address and that password here."
      ],
      "hint": "SMTP AUTH must be enabled for the mailbox in Microsoft 365 admin. Limit ~10,000 recipients/day."
    },
    "zoho": {
      "label": "Zoho Mail",
      "host": "smtp.zoho.com",
      "port": 465,
      "security": "ssl",
      "per_day": 200,
      "per_hour": 50,
      "domains": [
        "zoho.com",
        "zohomail.com"
      ],
      "password_label": "Password (or app-specific password)",
      "help_url": "https://accounts.zoho.com/home#security/app_password",
      "steps": [
        "If two-factor sign-in is on, create an app-specific password in Zoho Accounts.",
        "Paid business plans: open Advanced and change the server to smtppro.zoho.com.",
        "Enter your full email address and password here."
      ],
      "hint": "Use smtppro.zoho.com for paid business plans. Generate an app password if 2FA is on."
    },
    "yahoo": {
      "label": "Yahoo Mail",
      "host": "smtp.mail.yahoo.com",
      "port": 465,
      "security": "ssl",
      "per_day": 200,
      "per_hour": 50,
      "domains": [
        "yahoo.com",
        "ymail.com",
        "rocketmail.com"
      ],
      "password_label": "App password",
      "help_url": "https://login.yahoo.com/account/security/app-passwords",
      "steps": [
        "Open Yahoo Account Security (button below).",
        "Choose \"Generate app password\" and name it \"Mailer\".",
        "Paste that password here (your normal password will not work)."
      ],
      "hint": "Requires an app password."
    },
    "custom": {
      "label": "Other (cPanel / hosting / custom)",
      "host": "",
      "port": 587,
      "security": "starttls",
      "per_day": 200,
      "per_hour": 50,
      "domains": [],
      "password_label": "Email password",
      "help_url": "",
      "steps": [
        "Use the same email address and password you use to log in to webmail.",
        "The server is usually mail.yourdomain.com. We'll guess it from your email.",
        "Not working? Ask your host for the SMTP server, port and hourly limit."
      ],
      "hint": "Ask your host for the SMTP server, port and hourly sending limit (often mail.yourdomain.com)."
    }
  },
  "defaultLimits": {
    "per_hour": 50,
    "per_day": 200,
    "delay_seconds": 3
  }
};
