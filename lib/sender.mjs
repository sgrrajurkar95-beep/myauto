// SMTP sending through the user's own email account (nodemailer).
//
// Every recipient gets their own individual email, so addresses are never exposed to
// other recipients. Serverless functions only run for a few seconds, so a campaign is sent
// in short "steps" (see app.mjs); this module handles one connection and one message.
import { cidFor, imageNames, personalise, render } from "./email-builder.mjs";
import { UserError } from "./errors.mjs";
import presetData from "./presets.mjs";

export const PRESETS = presetData.presets;
export const DEFAULT_LIMITS = presetData.defaultLimits;

const CONNECTION_CODES = new Set(["ECONNECTION", "ETIMEDOUT", "ESOCKET", "EDNS", "ECONNREFUSED", "ECONNRESET", "EPROTOCOL", "ETLS"]);

export function transportOptions(cfg, password) {
  const security = cfg.security || "starttls";
  return {
    host: String(cfg.host || "").trim(),
    port: Number(cfg.port) || 587,
    secure: security === "ssl",
    requireTLS: security === "starttls",
    ignoreTLS: security === "none",
    auth: cfg.username ? { user: cfg.username, pass: password || "" } : undefined,
    pool: true,
    maxConnections: 1,
    connectionTimeout: 10000,
    greetingTimeout: 8000,
    socketTimeout: 15000,
  };
}

const serverSaid = (e) => String(e.response || e.message || e).trim();

/** Turn a nodemailer error into a message a non-technical user can act on. */
export function explain(e, cfg) {
  const where = `${cfg.host}:${cfg.port}`;
  if (e.code === "EAUTH") return `Login failed - check username and (app) password. Server said: ${serverSaid(e)}`;
  if (CONNECTION_CODES.has(e.code) || /ssl|tls|certificate|wrong version/i.test(e.message || "")) {
    let hint = "";
    if (/ssl|tls|wrong version|socket closed|disconnect|ECONNRESET/i.test(`${e.message} ${e.code}`)) {
      const other = cfg.security !== "ssl" ? "SSL/TLS on port 465" : "STARTTLS on port 587";
      hint = ` The secure connection was cut off. Try ${other} instead (Advanced settings).`;
    }
    return `Could not connect to ${where} - ${e.message}.${hint}`;
  }
  return `The email server refused: ${serverSaid(e)}`;
}

export const isConnectionError = (e) => CONNECTION_CODES.has(e?.code);
export const isRecipientRejected = (e) => e?.code === "EENVELOPE" && (e.rejected?.length > 0 || /recipient/i.test(e.message));

/** Open (and test) a connection. Throws UserError with a friendly message. */
export async function connect(createTransport, cfg, password) {
  if (!String(cfg.host || "").trim()) throw new UserError("SMTP server is not configured.");
  const transport = createTransport(transportOptions(cfg, password));
  try {
    await transport.verify();
  } catch (e) {
    transport.close();
    throw new UserError(explain(e, cfg));
  }
  return transport;
}

/** Build the nodemailer message for one recipient. images: Map of upload name -> { data, metadata }. */
export function buildMessage(cfg, subject, design, toEmail, toName, images, footer = "") {
  const { html, text } = render(design, { name: toName, footer });
  const fromEmail = cfg.from_email || cfg.username;
  const attachments = [];
  for (const name of new Set(imageNames(design))) {
    const img = images.get(name);
    if (img) {
      attachments.push({ filename: name, content: img.data, cid: cidFor(name), contentDisposition: "inline",
        contentType: img.metadata?.contentType });
    }
  }
  return {
    from: { name: cfg.from_name || "", address: fromEmail },
    to: toName ? { name: toName, address: toEmail } : toEmail,
    replyTo: cfg.reply_to || undefined,
    subject: personalise(subject, toName),
    text,
    html,
    attachments,
    // Lets mail apps show a one-click "Unsubscribe" that emails you; no tracking involved.
    headers: { "List-Unsubscribe": `<mailto:${cfg.reply_to || fromEmail}?subject=Unsubscribe>` },
  };
}

/** How many more emails the sending limits allow right now. sentLog: timestamps (ms). */
export function quotaLeft(sentLog, limits, now = Date.now()) {
  const perHour = Number.parseInt(limits.per_hour, 10) || 0;
  const perDay = Number.parseInt(limits.per_day, 10) || 0;
  const left = [];
  if (perHour > 0) left.push(perHour - sentLog.filter((t) => t > now - 3600e3).length);
  if (perDay > 0) left.push(perDay - sentLog.filter((t) => t > now - 86400e3).length);
  return left.length ? Math.max(0, Math.min(...left)) : 1e9;
}
