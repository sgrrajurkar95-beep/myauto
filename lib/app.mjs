// The MyAuto Email server: one request handler (Web Request -> Response) used by the
// Vercel function, the local dev server and the tests.
import { randomBytes } from "node:crypto";

import { isValidEmail, parseFile, parseText } from "./contacts.mjs";
import { decrypt, deriveKeys, encrypt, makeSession, readSession, safeEqual } from "./crypto.mjs";
import { personalise, render, UPLOAD_NAME_RE, imageNames } from "./email-builder.mjs";
import { UserError } from "./errors.mjs";
import {
  DEFAULT_LIMITS, PRESETS, buildMessage, connect, explain, isConnectionError, isRecipientRejected, quotaLeft,
} from "./sender.mjs";

const MAX_IMAGE_BYTES = 4 * 1024 * 1024;  // Vercel functions accept request bodies up to 4.5 MB
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const LEASE_MS = 20000;                   // one sending step at a time per campaign
const SESSION_COOKIE = "myauto_session";
const SESSION_AGE = 7 * 24 * 3600;
const IMAGE_SIGNATURES = [
  [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], "png", "image/png"],
  [[0xff, 0xd8, 0xff], "jpg", "image/jpeg"],
  [[0x47, 0x49, 0x46, 0x38], "gif", "image/gif"],
];

export const DEFAULT_DESIGN = {
  accent: "#4f46e5",
  blocks: [
    { type: "heading", text: "Hello {{name}}!", align: "left" },
    { type: "text", text: "Write your message here. Use **bold** or *italic* for emphasis.", align: "left" },
    { type: "button", text: "Shop now", url: "https://example.com", color: "#4f46e5", align: "left" },
  ],
};
export const DEFAULT_FOOTER = "You are receiving this email because you are a customer of ours.\n" +
  'To stop receiving these emails, simply reply with "Unsubscribe".';
const SETUP_MESSAGE = "This app has no password yet. In Vercel open your project > Settings > Environment Variables, " +
  "add MAILER_APP_PASSWORD with a strong password, then redeploy.";

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", ...headers } });
const redirect = (location, headers = {}) => new Response(null, { status: 303, headers: { Location: location, ...headers } });

function cookieValue(request, name) {
  for (const part of (request.headers.get("cookie") || "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return "";
}

export function createApp({
  storage, createTransport, appPassword = "", loginRequired = true, secureCookies = true,
  now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), stepBudgetMs = 5000,
}) {
  // --- storage helpers ----------------------------------------------------
  const get = async (key, fallback) => (await storage.getJSON(key))?.data ?? fallback;
  const put = (key, value) => storage.setJSON(key, value);

  /** Read-modify-write with a retry when another request changed the value in between. */
  async function mutate(key, fn, fallback) {
    for (let attempt = 0; attempt < 8; attempt++) {
      const current = await storage.getJSON(key);
      const next = await fn(structuredClone(current?.data ?? fallback));
      if (next === undefined) return { data: current?.data ?? fallback, written: false };
      const ok = await storage.setJSON(key, next, current ? { onlyIfMatch: current.etag } : { onlyIfNew: true });
      if (ok) return { data: next, written: true };
    }
    throw new UserError("The app is busy - please try again.");
  }

  const smtpConfig = () => get("setting-smtp", {});
  const limits = async () => ({ ...DEFAULT_LIMITS, ...(await get("setting-limits", {})) });
  const footer = () => get("setting-footer", DEFAULT_FOOTER);
  const sentLog = async () => (await get("sentlog", [])).filter((t) => t > now() - 86400e3);

  const localSession = { csrf: randomBytes(24).toString("base64url") };  // used when no login is required (own computer)
  let keysPromise;
  const keys = () => (keysPromise ||= deriveKeys(storage, appPassword));
  const smtpPassword = async (cfg) => (cfg.password ? decrypt(await keys(), cfg.password) : "");

  async function loadImages(design) {
    const images = new Map();
    for (const name of new Set(imageNames(design))) {
      const img = await storage.getBytes(`upload-${name}`);
      if (img) images.set(name, img);
    }
    return images;
  }

  // --- request plumbing ---------------------------------------------------
  async function body(request) {
    try { return await request.json(); } catch { return {}; }
  }

  async function uploadedFile(request, field, maxBytes, tooBig) {
    if (Number(request.headers.get("content-length") || 0) > maxBytes + 64 * 1024) throw new UserError(tooBig);
    let form;
    try { form = await request.formData(); } catch { return null; }
    const file = form.get(field);
    if (!file || typeof file === "string" || !file.size) return null;
    if (file.size > maxBytes) throw new UserError(tooBig);
    return { name: file.name || "", data: Buffer.from(await file.arrayBuffer()) };
  }

  function sessionCookie(value, maxAge) {
    return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secureCookies ? "; Secure" : ""}`;
  }

  async function currentSession(request) {
    return readSession(await keys(), cookieValue(request, SESSION_COOKIE));
  }

  // --- settings -----------------------------------------------------------
  async function mergedSmtp(data) {
    const cfg = { ...(await smtpConfig()) };
    for (const k of ["preset", "host", "security", "username", "from_email", "from_name", "reply_to"]) {
      if (k in data) cfg[k] = String(data[k] ?? "").trim();
    }
    if ("port" in data) {
      const port = Number(data.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new UserError("Port must be a number.");
      cfg.port = port;
    }
    if (!["ssl", "starttls", "none"].includes(cfg.security)) cfg.security = "starttls";
    if (data.password) {
      let password = String(data.password);
      if (["gmail", "yahoo"].includes(cfg.preset)) password = password.replace(/\s+/g, "");  // shown with spaces, contain none
      cfg.password = encrypt(await keys(), password);
    }
    const fromEmail = cfg.from_email || cfg.username || "";
    if (fromEmail && !isValidEmail(fromEmail)) throw new UserError("'From' email address is not valid.");
    return cfg;
  }

  async function usage() {
    const log = await sentLog();
    return { last_hour: log.filter((t) => t > now() - 3600e3).length, last_day: log.length, left: quotaLeft(log, await limits(), now()) };
  }

  async function getSettings() {
    const { password, ...cfg } = await smtpConfig();
    return json({ smtp: { ...cfg, has_password: Boolean(password) }, limits: await limits(), footer: await footer(),
      presets: PRESETS, usage: await usage() });
  }

  async function saveSettings(data) {
    if (data.smtp) await put("setting-smtp", await mergedSmtp(data.smtp));
    if (data.limits) {
      const int = (v) => Math.max(0, Number.parseInt(v, 10) || 0);
      const delay = Math.max(0, Math.min(60, Number.parseFloat(data.limits.delay_seconds) || 0));
      await put("setting-limits", { per_hour: int(data.limits.per_hour), per_day: int(data.limits.per_day), delay_seconds: delay });
    }
    if ("footer" in data) await put("setting-footer", String(data.footer ?? "").slice(0, 2000));
    return json({ ok: true });
  }

  async function testConnection(data, save) {
    const cfg = await mergedSmtp(data);
    if (save && !cfg.host) throw new UserError("Enter your SMTP server (open Advanced settings).");
    const transport = await connect(createTransport, cfg, await smtpPassword(cfg));
    transport.close();
    if (!save) return json({ ok: true, message: "Connection and login successful." });
    await put("setting-smtp", cfg);
    return json({ ok: true, message: "Connected! Your email account is ready to send." });
  }

  // --- contacts -----------------------------------------------------------
  const listContacts = async () => (await get("contacts", { next_id: 1, items: [] })).items;

  async function addContacts(found, invalid) {
    let added = 0;
    await mutate("contacts", (doc) => {
      added = 0;
      const known = new Set(doc.items.map((c) => c.email));
      for (const [email, name] of found) {
        if (known.has(email)) continue;
        known.add(email);
        doc.items.unshift({ id: doc.next_id++, email, name });
        added++;
      }
      return doc;
    }, { next_id: 1, items: [] });
    return json({ added, duplicates: found.length - added, invalid: invalid.slice(0, 50) });
  }

  async function deleteContacts(data) {
    const ids = new Set((data.ids || []).map(Number));
    await mutate("contacts", (doc) => {
      doc.items = data.all ? [] : doc.items.filter((c) => !ids.has(c.id));
      return doc;
    }, { next_id: 1, items: [] });
    return json({ ok: true });
  }

  // --- images -------------------------------------------------------------
  async function uploadImage(request) {
    const file = await uploadedFile(request, "image", MAX_IMAGE_BYTES,
      "Image is too large (max 4 MB). Large images also hurt deliverability.");
    if (!file) throw new UserError("No image received.");
    const d = file.data;
    let match = IMAGE_SIGNATURES.find(([sig]) => sig.every((b, i) => d[i] === b));
    if (!match && d.subarray(0, 4).toString() === "RIFF" && d.subarray(8, 12).toString() === "WEBP") match = [null, "webp", "image/webp"];
    if (!match) throw new UserError("Please upload a PNG, JPG, GIF or WebP image.");
    const name = `${randomBytes(16).toString("hex")}.${match[1]}`;
    await storage.setBytes(`upload-${name}`, d, { contentType: match[2] });
    return json({ src: name, url: `/uploads/${name}` });
  }

  async function serveUpload(name) {
    const img = UPLOAD_NAME_RE.test(name) ? await storage.getBytes(`upload-${name}`) : null;
    if (!img) return new Response("Not found", { status: 404 });
    // Names are random and never reused, so the image can be cached for good.
    return new Response(img.data, { headers: { "Content-Type": img.metadata?.contentType || "application/octet-stream",
      "Cache-Control": "public, max-age=31536000, immutable" } });
  }

  // --- campaigns ----------------------------------------------------------
  async function checkReady(subject, design) {
    const cfg = await smtpConfig();
    if (!cfg.host || !(cfg.from_email || cfg.username)) return "Set up your SMTP email account in Settings first.";
    if (cfg.username && !(await smtpPassword(cfg))) return "SMTP password is missing - enter it again in Settings.";
    if (!String(subject).trim()) return "Please add an email subject.";
    if (!(design.blocks || []).some((b) => ["text", "heading", "image", "button"].includes(b?.type))) return "Your email is empty.";
    return null;
  }

  function status(c) {
    const count = (s) => c.recipients.filter((r) => r.status === s).length;
    return { campaign_id: c.id, state: c.state, message: c.message, sent: count("sent"), failed: count("failed"),
      pending: count("pending"), total: c.recipients.length };
  }

  const activeCampaign = async () => {
    const id = await get("setting-active", null);
    return id ? get(`campaign-${id}`, null) : null;
  };
  const jobRunning = async () => (await activeCampaign())?.state === "running";

  async function createCampaign(subject, design, recipients) {
    const { data: id } = await mutate("campaign-seq", (n) => n + 1, 0);
    await put(`campaign-${id}`, {
      id, subject, design, created: new Date(now()).toISOString().replace("T", " ").slice(0, 19),
      state: "running", message: "Starting...", lease: 0,
      recipients: recipients.map((r, i) => ({ id: i + 1, email: r.email, name: r.name || "", status: "pending", error: "" })),
    });
    await mutate("campaigns", (ids) => [id, ...ids], []);
    await put("setting-active", id);
    return id;
  }

  async function listCampaigns() {
    const ids = (await get("campaigns", [])).slice(0, 20);
    const docs = await Promise.all(ids.map((id) => get(`campaign-${id}`, null)));
    return docs.filter(Boolean).map((c) => {
      const s = status(c);
      return { id: c.id, subject: c.subject, created: c.created, total: s.total, sent: s.sent, failed: s.failed, pending: s.pending };
    });
  }

  /**
   * Send as many emails of a running campaign as fit in one short function run.
   * Returns { job, wait_ms }: the browser calls again (after wait_ms) while the job is running.
   */
  async function step(cid) {
    const key = `campaign-${cid}`;
    const lease = await mutate(key, (c) => {
      if (!c) throw new HttpError(404, "Campaign not found.");
      if (c.state !== "running" || now() - (c.lease || 0) < LEASE_MS) return undefined;
      c.lease = now();
      return c;
    }, null);
    let c = lease.data;
    if (!lease.written) return json({ job: status(c), wait_ms: c.state === "running" ? 3000 : 0 });

    const started = now();
    const cfg = await smtpConfig();
    const password = await smtpPassword(cfg);
    const lim = await limits();
    const foot = await footer();
    const images = await loadImages(c.design);
    let transport = null, state = "running", message = c.message, waitMs = 0, reconnected = 0;

    const record = async (rid, recipientStatus, error = "") => {
      ({ data: c } = await mutate(key, (doc) => {
        const r = doc.recipients.find((x) => x.id === rid);
        Object.assign(r, { status: recipientStatus, error: error.slice(0, 500), sent_at: now() });
        return doc;
      }, null));
      await mutate("sentlog", (log) => [...log.filter((t) => t > now() - 86400e3), now()], []);
    };

    try {
      for (;;) {
        if (c.state !== "running") break;  // stopped from another request
        const r = c.recipients.find((x) => x.status === "pending");
        if (!r) {
          const s = status(c);
          state = "done";
          message = `Finished: ${s.sent} sent` + (s.failed ? `, ${s.failed} failed` : "") + ".";
          break;
        }
        const log = await sentLog();
        if (quotaLeft(log, lim, now()) <= 0) {
          state = "limit";
          message = "Sending limit reached. Remaining emails are saved - resume from the Send page after the limit resets.";
          break;
        }
        const gap = (Number(lim.delay_seconds) || 0) * 1000 - (now() - Math.max(0, ...log));
        const elapsed = now() - started;
        if (elapsed + Math.max(0, gap) > stepBudgetMs) { waitMs = Math.max(0, Math.min(gap, 60000)); break; }
        if (gap > 0) await sleep(gap);

        if (!transport) {
          message = "Connecting to SMTP server...";
          transport = await connect(createTransport, cfg, password);
        }
        const msg = buildMessage(cfg, c.subject, c.design, r.email, r.name, images, foot);
        try {
          await transport.sendMail(msg);
          await record(r.id, "sent");
        } catch (e) {
          if (isRecipientRejected(e)) {
            await record(r.id, "failed", `Address rejected: ${String(e.response || e.message)}`);
          } else if (isConnectionError(e) && reconnected++ < 1) {
            transport.close();
            transport = null;  // reconnect once on the next loop
            continue;
          } else if (isConnectionError(e)) {
            state = "error";
            message = `Lost connection to the SMTP server: ${e.message}. Remaining emails are saved.`;
            break;
          } else {
            // Sender refused / data errors usually mean the provider's own limit was hit.
            state = "error";
            message = `Server refused to send: ${explain(e, cfg)} This often means the provider's sending limit ` +
              "was reached. Remaining emails are saved.";
            break;
          }
        }
        const s = status(c);
        message = `Sent ${s.sent} of ${s.total}`;
      }
    } catch (e) {
      state = "error";
      message = e instanceof UserError ? e.message : `Unexpected error: ${e.message}`;
    } finally {
      transport?.close();
      ({ data: c } = await mutate(key, (doc) => {
        doc.lease = 0;
        if (doc.state === "running") Object.assign(doc, { state, message });
        return doc;
      }, null));
    }
    return json({ job: status(c), wait_ms: c.state === "running" ? waitMs : 0 });
  }

  async function startSend(data) {
    if (await jobRunning()) throw new HttpError(409, "A send is already in progress. Open Review & send to continue or stop it.");
    const subject = String(data.subject ?? "");
    const design = data.design && typeof data.design === "object" ? data.design : {};
    const error = await checkReady(subject, design);
    if (error) throw new UserError(error);
    let everyone = await listContacts();
    if (Array.isArray(data.contact_ids)) {
      const wanted = new Set(data.contact_ids.map(Number));
      everyone = everyone.filter((c) => wanted.has(c.id));
    }
    if (!everyone.length) throw new UserError("No recipients selected.");
    await put("setting-draft", { subject, design });
    return json({ ok: true, campaign_id: await createCampaign(subject, design, everyone) });
  }

  async function resume(cid, data) {
    if (await jobRunning()) throw new HttpError(409, "A send is already in progress.");
    const { data: c } = await mutate(`campaign-${cid}`, (doc) => {
      if (!doc) throw new HttpError(404, "Campaign not found.");
      if (data.retry_failed) doc.recipients.forEach((r) => { if (r.status === "failed") Object.assign(r, { status: "pending", error: "" }); });
      if (!doc.recipients.some((r) => r.status === "pending")) throw new UserError("Nothing left to send for this campaign.");
      return Object.assign(doc, { state: "running", message: "Resuming...", lease: 0 });
    }, null);
    await put("setting-active", c.id);
    return json({ ok: true });
  }

  async function sendTest(data) {
    const to = String(data.to ?? "").trim();
    if (!isValidEmail(to)) throw new UserError("Enter a valid email address for the test.");
    const subject = String(data.subject ?? ""), design = data.design && typeof data.design === "object" ? data.design : {};
    const error = await checkReady(subject, design);
    if (error) throw new UserError(error);
    const cfg = await smtpConfig();
    const transport = await connect(createTransport, cfg, await smtpPassword(cfg));
    try {
      await transport.sendMail(buildMessage(cfg, "[TEST] " + subject, design, to, "", await loadImages(design), await footer()));
    } catch (e) {
      throw new UserError(`Test email failed: ${explain(e, cfg)}`);
    } finally {
      transport.close();
    }
    return json({ ok: true, message: `Test email sent to ${to}.` });
  }

  // --- router -------------------------------------------------------------
  async function route(request) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = request.method;
    const is = (m, p) => method === m && path === p;

    // Public routes
    if (method === "GET" && path.startsWith("/uploads/")) return serveUpload(path.slice(9));
    if (is("GET", "/api/contacts/sample.csv")) {
      return new Response("email,name\njane@example.com,Jane Doe\njohn@example.com,John Smith\n", {
        headers: { "Content-Type": "text/csv", "Content-Disposition": "attachment; filename=contacts-sample.csv" } });
    }
    if (loginRequired && !appPassword) return json({ error: SETUP_MESSAGE, setup: true }, 503);
    if (is("POST", "/api/login")) {
      const form = await request.formData().catch(() => null);
      if (!safeEqual(form?.get("password") || "", appPassword)) {
        await sleep(1000);  // slow down password guessing
        return redirect("/login.html?error=1");
      }
      return redirect("/", { "Set-Cookie": sessionCookie(makeSession(await keys(), SESSION_AGE), SESSION_AGE) });
    }
    if (path === "/api/logout") return redirect("/login.html", { "Set-Cookie": sessionCookie("", 0) });

    // Everything else needs a login, and POSTs need the CSRF token from /api/session.
    const session = loginRequired ? await currentSession(request) : localSession;
    if (!session) return json({ error: "Not logged in" }, 401);
    if (is("GET", "/api/session")) return json({ csrf: session.csrf, login: loginRequired });
    if (method === "POST" && !safeEqual(request.headers.get("x-csrf-token") || "", session.csrf)) {
      return json({ error: "Session expired - please reload the page." }, 403);
    }

    if (is("GET", "/api/settings")) return getSettings();
    if (is("POST", "/api/settings")) return saveSettings(await body(request));
    if (is("POST", "/api/smtp/test")) return testConnection(await body(request), false);
    if (is("POST", "/api/smtp/connect")) return testConnection(await body(request), true);
    if (is("POST", "/api/smtp/disconnect")) { await put("setting-smtp", {}); return json({ ok: true }); }

    if (is("GET", "/api/contacts")) return json({ contacts: await listContacts() });
    if (is("POST", "/api/contacts/manual")) return addContacts(...parseText((await body(request)).text || ""));
    if (is("POST", "/api/contacts/import")) {
      const file = await uploadedFile(request, "file", MAX_FILE_BYTES, "File is too large (max 4 MB).");
      if (!file?.name) throw new UserError("Choose a CSV or Excel (.xlsx) file.");
      let found, invalid;
      try {
        [found, invalid] = await parseFile(file.name, file.data);
      } catch (e) {
        if (e instanceof UserError) throw e;
        throw new UserError("Could not read that file. Save it as .csv or .xlsx and try again.");
      }
      if (!found.length) throw new UserError("No email addresses found in that file.");
      return addContacts(found, invalid);
    }
    if (is("POST", "/api/contacts/delete")) return deleteContacts(await body(request));

    if (is("GET", "/api/draft")) return json(await get("setting-draft", { subject: "", design: DEFAULT_DESIGN }));
    if (is("POST", "/api/draft")) {
      const data = await body(request);
      await put("setting-draft", { subject: String(data.subject ?? "").slice(0, 300), design: data.design || DEFAULT_DESIGN });
      return json({ ok: true });
    }
    if (is("POST", "/api/upload")) return uploadImage(request);
    if (is("POST", "/api/preview")) {
      const data = await body(request);
      const name = data.name ?? "Jane";
      const { html } = render(data.design || {}, { name, imageUrl: (f) => `/uploads/${f}`, footer: await footer() });
      return json({ html, subject: personalise(data.subject || "", name) });
    }

    if (is("POST", "/api/send-test")) return sendTest(await body(request));
    if (is("POST", "/api/send")) return startSend(await body(request));
    if (is("GET", "/api/job")) {
      const c = await activeCampaign();
      return json({ job: c ? status(c) : null, quota_left: (await usage()).left });
    }
    if (is("POST", "/api/job/stop")) {
      const id = await get("setting-active", null);
      if (id) {
        await mutate(`campaign-${id}`, (c) => (c?.state === "running"
          ? Object.assign(c, { state: "stopped", message: "Stopped. Remaining emails are saved - you can resume later." })
          : undefined), null);
      }
      return json({ ok: true });
    }
    if (is("GET", "/api/campaigns")) return json({ campaigns: await listCampaigns() });
    const m = path.match(/^\/api\/campaigns\/(\d+)\/(resume|failed|step)$/);
    if (m && method === "POST" && m[2] === "resume") return resume(Number(m[1]), await body(request));
    if (m && method === "POST" && m[2] === "step") return step(Number(m[1]));
    if (m && method === "GET" && m[2] === "failed") {
      const c = await get(`campaign-${m[1]}`, null);
      if (!c) throw new HttpError(404, "Campaign not found.");
      return json({ failed: c.recipients.filter((r) => r.status === "failed").map(({ email, error }) => ({ email, error })) });
    }
    return json({ error: "Not found" }, 404);
  }

  return async function handle(request) {
    try {
      return await route(request);
    } catch (e) {
      if (e instanceof UserError) return json({ error: e.message }, 400);
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: "Something went wrong on the server. Please try again." }, 500);
    }
  };
}
