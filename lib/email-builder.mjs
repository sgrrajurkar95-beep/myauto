// Turns the editor's block design into email-safe HTML and a plain-text version.
//
// The same function renders the in-app preview and the email that is sent, so the
// preview is exactly what recipients get. No tracking pixels or link rewriting.
//
// Design format:
// {
//   "blocks": [
//     {"type": "heading", "text": "...", "align": "left|center|right"},
//     {"type": "text", "text": "...", "align": ...},       // **bold**, *italic*
//     {"type": "image", "src": "<uploaded file name>", "alt": "", "link": "", "width": 100},
//     {"type": "button", "text": "...", "url": "...", "color": "#2563eb", "align": ...},
//     {"type": "divider"}
//   ],
//   "accent": "#2563eb"
// }
// Text may contain {{name}} which is replaced with the recipient's name.

const SAFE_URL_RE = /^(https?:\/\/|mailto:|tel:)/i;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
export const UPLOAD_NAME_RE = /^[a-f0-9]{32}\.(png|jpe?g|gif|webp)$/;
const ALIGNS = ["left", "center", "right"];
const FONT = "Arial, Helvetica, sans-serif";

export function escapeHtml(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#x27;");
}

export function safeUrl(url) {
  url = String(url || "").trim();
  if (!url) return "";
  if (!SAFE_URL_RE.test(url)) {
    if (url.includes("@") && !url.includes(" ") && !url.includes("/")) url = "mailto:" + url;
    else if (url.includes(".") && !url.includes(" ")) url = "https://" + url;
    else return "";
  }
  return url;
}

const color = (v, fallback = "#2563eb") => (typeof v === "string" && COLOR_RE.test(v) ? v : fallback);
const align = (b) => (ALIGNS.includes(b.align) ? b.align : "left");
const hasText = (v) => typeof v === "string" && v.trim() !== "";

export function personalise(text, name) {
  return String(text || "").replace(/\{\{\s*(first_?)?name\s*\}\}/gi, () => name || "there");
}

/** Escape text, then apply **bold** / *italic* and keep line breaks. */
function inline(text, name) {
  let out = escapeHtml(personalise(text, name));
  out = out.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(?<![\w*])\*(?!\s)(.+?)(?<!\s)\*(?![\w*])/g, "<em>$1</em>");
  return out.replace(/\n/g, "<br>");
}

const plain = (text, name) => personalise(text, name).replace(/\*\*(.+?)\*\*|\*(.+?)\*/g, (_, a, b) => a || b);

/** Uploaded image files referenced by a design. */
export function imageNames(design) {
  return (design?.blocks || [])
    .filter((b) => b?.type === "image" && UPLOAD_NAME_RE.test(b.src || ""))
    .map((b) => b.src);
}

export const cidFor = (filename) => filename.split(".")[0] + "@mailer";

/**
 * Returns { html, text }. imageUrl(filename) is the <img src>: a "cid:" reference to an
 * inline attachment when sending, an /uploads/ URL for the preview.
 */
export function render(design, { name = "", imageUrl, footer = "" } = {}) {
  imageUrl = imageUrl || ((f) => "cid:" + cidFor(f));
  design = design && typeof design === "object" ? design : {};
  const accent = color(design.accent);
  const rows = [], textParts = [];

  for (const b of Array.isArray(design.blocks) ? design.blocks : []) {
    if (!b || typeof b !== "object") continue;
    const a = align(b);
    if (b.type === "heading" && hasText(b.text)) {
      rows.push(`<tr><td style="padding:8px 32px;text-align:${a};font-family:${FONT};` +
        `font-size:24px;line-height:1.3;font-weight:bold;color:#111827;">${inline(b.text, name)}</td></tr>`);
      textParts.push(plain(b.text, name).toUpperCase());
    } else if (b.type === "text" && hasText(b.text)) {
      rows.push(`<tr><td style="padding:8px 32px;text-align:${a};font-family:${FONT};` +
        `font-size:16px;line-height:1.6;color:#374151;">${inline(b.text, name)}</td></tr>`);
      textParts.push(plain(b.text, name));
    } else if (b.type === "image" && UPLOAD_NAME_RE.test(b.src || "")) {
      const w = Number.parseInt(b.width, 10);
      const width = Number.isFinite(w) ? Math.max(10, Math.min(100, w)) : 100;
      const px = Math.floor((536 * width) / 100);
      let img = `<img src="${escapeHtml(imageUrl(b.src))}" alt="${escapeHtml(b.alt || "")}" width="${px}" ` +
        `style="display:inline-block;width:100%;max-width:${px}px;height:auto;border:0;">`;
      const link = safeUrl(b.link);
      if (link) {
        img = `<a href="${escapeHtml(link)}" target="_blank">${img}</a>`;
        textParts.push(`[${b.alt || "Image"}] ${link}`);
      }
      rows.push(`<tr><td style="padding:8px 32px;text-align:${a};">${img}</td></tr>`);
    } else if (b.type === "button" && hasText(b.text) && safeUrl(b.url)) {
      const url = safeUrl(b.url);
      rows.push(`<tr><td style="padding:16px 32px;text-align:${a};">` +
        `<table role="presentation" cellpadding="0" cellspacing="0" border="0" ` +
        `style="display:inline-table;border-collapse:separate;"><tr>` +
        `<td style="background:${color(b.color, accent)};border-radius:6px;">` +
        `<a href="${escapeHtml(url)}" target="_blank" style="display:inline-block;` +
        `padding:12px 28px;font-family:${FONT};font-size:16px;font-weight:bold;` +
        `color:#ffffff;text-decoration:none;border-radius:6px;">${escapeHtml(personalise(b.text, name))}</a>` +
        `</td></tr></table></td></tr>`);
      textParts.push(`${personalise(b.text, name)}: ${url}`);
    } else if (b.type === "divider") {
      rows.push('<tr><td style="padding:16px 32px;"><div style="border-top:1px solid #e5e7eb;' +
        'font-size:0;line-height:0;">&nbsp;</div></td></tr>');
      textParts.push("-".repeat(40));
    }
  }

  let footerHtml = "";
  if (hasText(footer)) {
    footerHtml = `<tr><td style="padding:24px 32px 8px;text-align:center;font-family:${FONT};` +
      `font-size:12px;line-height:1.5;color:#9ca3af;">${inline(footer, name)}</td></tr>`;
    textParts.push("--\n" + plain(footer, name));
  }

  const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f3f4f6;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f3f4f6;">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:#ffffff;border-radius:8px;">
<tr><td style="height:16px;font-size:0;line-height:0;">&nbsp;</td></tr>
${rows.join("\n")}
${footerHtml}
<tr><td style="height:16px;font-size:0;line-height:0;">&nbsp;</td></tr>
</table>
</td></tr></table>
</body></html>`;
  return { html, text: textParts.join("\n\n") + "\n" };
}
