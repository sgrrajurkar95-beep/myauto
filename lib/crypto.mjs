// Secrets: the SMTP password is encrypted with AES-256-GCM and the login session is an
// HMAC-signed cookie. Both keys are derived (scrypt) from MAILER_APP_PASSWORD plus a random
// salt kept in storage, so the stored data alone can't unlock the SMTP password.
// Changing MAILER_APP_PASSWORD logs everyone out and means re-entering the SMTP password.
import { createCipheriv, createDecipheriv, createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scryptAsync = promisify(scrypt);
const SALT_KEY = "meta-salt";
const cache = new Map();

export async function deriveKeys(storage, appPassword) {
  let salt = (await storage.getJSON(SALT_KEY))?.data;
  if (!salt) {
    await storage.setJSON(SALT_KEY, randomBytes(16).toString("hex"), { onlyIfNew: true });
    salt = (await storage.getJSON(SALT_KEY)).data;  // another request may have won the race
  }
  const id = `${salt}:${appPassword}`;
  if (!cache.has(id)) {
    const raw = await scryptAsync(appPassword, salt, 64);
    cache.set(id, { enc: raw.subarray(0, 32), mac: raw.subarray(32) });
  }
  return cache.get(id);
}

export function encrypt(keys, text) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", keys.enc, iv);
  const ct = Buffer.concat([c.update(String(text), "utf8"), c.final()]);
  return "v1:" + Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64");
}

/** Returns "" when the value can't be decrypted (e.g. the app password changed). */
export function decrypt(keys, token) {
  try {
    if (!token?.startsWith("v1:")) return "";
    const raw = Buffer.from(token.slice(3), "base64");
    const d = createDecipheriv("aes-256-gcm", keys.enc, raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
  } catch {
    return "";
  }
}

const b64url = (buf) => Buffer.from(buf).toString("base64url");
const sign = (keys, data) => b64url(createHmac("sha256", keys.mac).update(data).digest());

export function makeSession(keys, maxAgeSeconds) {
  const payload = b64url(JSON.stringify({ exp: Date.now() + maxAgeSeconds * 1000, csrf: b64url(randomBytes(24)) }));
  return `${payload}.${sign(keys, payload)}`;
}

/** Returns the session payload ({ exp, csrf }) or null. */
export function readSession(keys, cookie) {
  const [payload, sig] = String(cookie || "").split(".");
  if (!payload || !sig || !safeEqual(sig, sign(keys, payload))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString());
    return data.exp > Date.now() ? data : null;
  } catch {
    return null;
  }
}

export function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}
