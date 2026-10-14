"""Turns the editor's block design into email-safe HTML and a plain-text version.

The same function renders the in-app preview and the email that is sent, so the
preview is exactly what recipients get. No tracking pixels or link rewriting.

Design format:
{
  "blocks": [
    {"type": "heading", "text": "...", "align": "left|center|right"},
    {"type": "text", "text": "...", "align": ...},       # **bold**, *italic*
    {"type": "image", "src": "<uploaded file name>", "alt": "", "link": "", "width": 100},
    {"type": "button", "text": "...", "url": "...", "color": "#2563eb", "align": ...},
    {"type": "divider"}
  ],
  "accent": "#2563eb"
}
Text may contain {{name}} which is replaced with the recipient's name.
"""
import html
import re

SAFE_URL_RE = re.compile(r"^(https?://|mailto:|tel:)", re.I)
COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
UPLOAD_NAME_RE = re.compile(r"^[a-f0-9]{32}\.(png|jpe?g|gif|webp)$")
ALIGNS = ("left", "center", "right")
FONT = "Arial, Helvetica, sans-serif"


def safe_url(url):
    url = (url or "").strip()
    if not url:
        return ""
    if not SAFE_URL_RE.match(url):
        if "@" in url and " " not in url and "/" not in url:
            url = "mailto:" + url
        elif "." in url and " " not in url:
            url = "https://" + url
        else:
            return ""
    return url


def _color(value, default="#2563eb"):
    return value if isinstance(value, str) and COLOR_RE.match(value) else default


def _align(block):
    a = block.get("align")
    return a if a in ALIGNS else "left"


def _personalise(text, name):
    fallback = name or "there"
    return re.sub(r"\{\{\s*(first_?)?name\s*\}\}", fallback, text or "", flags=re.I)


def _inline(text, name):
    """Escape text, then apply **bold** / *italic* and keep line breaks."""
    out = html.escape(_personalise(text, name))
    out = re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", out)
    out = re.sub(r"(?<![\w*])\*(?!\s)(.+?)(?<!\s)\*(?![\w*])", r"<em>\1</em>", out)
    return out.replace("\n", "<br>")


def _plain(text, name):
    return re.sub(r"\*\*(.+?)\*\*|\*(.+?)\*", lambda m: m.group(1) or m.group(2), _personalise(text, name))


def image_names(design):
    """Uploaded image files referenced by a design."""
    return [
        b["src"]
        for b in design.get("blocks", [])
        if b.get("type") == "image" and UPLOAD_NAME_RE.match(b.get("src") or "")
    ]


def cid_for(filename):
    return filename.split(".")[0] + "@mailer"


def render(design, name="", image_url=None, footer=""):
    """Return (html, text).

    image_url(filename) -> URL used for <img src>. For sending this returns a
    "cid:" reference to an inline attachment; for preview a local URL.
    """
    image_url = image_url or (lambda f: "cid:" + cid_for(f))
    accent = _color(design.get("accent"))
    rows, text_parts = [], []

    for b in design.get("blocks", []):
        kind = b.get("type")
        align = _align(b)
        if kind == "heading" and b.get("text", "").strip():
            rows.append(
                f'<tr><td style="padding:8px 32px;text-align:{align};font-family:{FONT};'
                f'font-size:24px;line-height:1.3;font-weight:bold;color:#111827;">'
                f"{_inline(b['text'], name)}</td></tr>"
            )
            text_parts.append(_plain(b["text"], name).upper())
        elif kind == "text" and b.get("text", "").strip():
            rows.append(
                f'<tr><td style="padding:8px 32px;text-align:{align};font-family:{FONT};'
                f'font-size:16px;line-height:1.6;color:#374151;">{_inline(b["text"], name)}</td></tr>'
            )
            text_parts.append(_plain(b["text"], name))
        elif kind == "image" and UPLOAD_NAME_RE.match(b.get("src") or ""):
            try:
                width = max(10, min(100, int(b.get("width") or 100)))
            except (TypeError, ValueError):
                width = 100
            px = int(536 * width / 100)
            alt = html.escape(b.get("alt") or "")
            img = (
                f'<img src="{html.escape(image_url(b["src"]))}" alt="{alt}" width="{px}" '
                f'style="display:inline-block;width:100%;max-width:{px}px;height:auto;border:0;">'
            )
            link = safe_url(b.get("link"))
            if link:
                img = f'<a href="{html.escape(link)}" target="_blank">{img}</a>'
                text_parts.append(f"[{b.get('alt') or 'Image'}] {link}")
            rows.append(f'<tr><td style="padding:8px 32px;text-align:{align};">{img}</td></tr>')
        elif kind == "button" and b.get("text", "").strip() and safe_url(b.get("url")):
            url = safe_url(b["url"])
            color = _color(b.get("color"), accent)
            label = html.escape(_personalise(b["text"], name))
            rows.append(
                f'<tr><td style="padding:16px 32px;text-align:{align};">'
                f'<table role="presentation" cellpadding="0" cellspacing="0" border="0" '
                f'style="display:inline-table;border-collapse:separate;"><tr>'
                f'<td style="background:{color};border-radius:6px;">'
                f'<a href="{html.escape(url)}" target="_blank" style="display:inline-block;'
                f"padding:12px 28px;font-family:{FONT};font-size:16px;font-weight:bold;"
                f'color:#ffffff;text-decoration:none;border-radius:6px;">{label}</a>'
                f"</td></tr></table></td></tr>"
            )
            text_parts.append(f"{_personalise(b['text'], name)}: {url}")
        elif kind == "divider":
            rows.append(
                '<tr><td style="padding:16px 32px;"><div style="border-top:1px solid #e5e7eb;'
                'font-size:0;line-height:0;">&nbsp;</div></td></tr>'
            )
            text_parts.append("-" * 40)

    footer_html = ""
    if footer.strip():
        footer_html = (
            f'<tr><td style="padding:24px 32px 8px;text-align:center;font-family:{FONT};'
            f'font-size:12px;line-height:1.5;color:#9ca3af;">{_inline(footer, name)}</td></tr>'
        )
        text_parts.append("--\n" + _plain(footer, name))

    body = "\n".join(rows)
    doc = f"""<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f3f4f6;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f3f4f6;">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:#ffffff;border-radius:8px;">
<tr><td style="height:16px;font-size:0;line-height:0;">&nbsp;</td></tr>
{body}
{footer_html}
<tr><td style="height:16px;font-size:0;line-height:0;">&nbsp;</td></tr>
</table>
</td></tr></table>
</body></html>"""
    return doc, "\n\n".join(text_parts) + "\n"
