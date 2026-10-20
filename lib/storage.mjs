// Key/value storage behind one small interface, so the same app code runs on
// Vercel (Upstash Redis), on your computer (files in ./data) and in tests (memory).
//
//   getJSON(key)                      -> { data, etag } | null
//   setJSON(key, data, conditions?)   -> true if written ({ onlyIfMatch: etag } | { onlyIfNew: true })
//   getBytes(key)                     -> { data: Buffer, metadata } | null
//   setBytes(key, buffer, metadata)
//   delete(key)
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const etagOf = (text) => createHash("sha1").update(text).digest("hex");

function conditionsHold(current, conditions = {}) {
  if (conditions.onlyIfNew) return current === undefined;
  if (conditions.onlyIfMatch) return current !== undefined && etagOf(current) === conditions.onlyIfMatch;
  return true;
}

export class MemoryStorage {
  constructor() {
    this.json = new Map();
    this.bytes = new Map();
  }

  async getJSON(key) {
    const text = this.json.get(key);
    return text === undefined ? null : { data: JSON.parse(text), etag: etagOf(text) };
  }

  async setJSON(key, data, conditions) {
    if (!conditionsHold(this.json.get(key), conditions)) return false;
    this.json.set(key, JSON.stringify(data));
    return true;
  }

  async getBytes(key) {
    return this.bytes.get(key) || null;
  }

  async setBytes(key, data, metadata = {}) {
    this.bytes.set(key, { data: Buffer.from(data), metadata });
  }

  async delete(key) {
    this.json.delete(key);
    this.bytes.delete(key);
  }
}

export class FileStorage {
  constructor(dir) {
    this.dir = dir;
  }

  file(key, ext) {
    return path.join(this.dir, `${key.replace(/[^a-zA-Z0-9._-]/g, "_")}${ext}`);
  }

  async read(file) {
    try { return await readFile(file); } catch (e) { if (e.code === "ENOENT") return undefined; throw e; }
  }

  async getJSON(key) {
    const buf = await this.read(this.file(key, ".json"));
    return buf === undefined ? null : { data: JSON.parse(buf), etag: etagOf(buf.toString()) };
  }

  async setJSON(key, data, conditions) {
    const file = this.file(key, ".json");
    const current = await this.read(file);
    if (!conditionsHold(current?.toString(), conditions)) return false;
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    await writeFile(`${file}.tmp`, JSON.stringify(data), { mode: 0o600 });
    await rename(`${file}.tmp`, file);
    return true;
  }

  async getBytes(key) {
    const data = await this.read(this.file(key, ".bin"));
    if (data === undefined) return null;
    const meta = await this.read(this.file(key, ".meta.json"));
    return { data, metadata: meta ? JSON.parse(meta) : {} };
  }

  async setBytes(key, data, metadata = {}) {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    await writeFile(this.file(key, ".bin"), data, { mode: 0o600 });
    await writeFile(this.file(key, ".meta.json"), JSON.stringify(metadata), { mode: 0o600 });
  }

  async delete(key) {
    for (const ext of [".json", ".bin", ".meta.json"]) await rm(this.file(key, ext), { force: true });
  }
}

// Upstash Redis over its REST API (the free Redis that Vercel's Marketplace adds in one click).
// Each JSON value sits next to a version counter ("<key>:v") that acts as its etag, and a small
// Lua script makes "write only if unchanged" atomic. Images are split into chunks because
// Upstash limits the size of a single request.
const CONDITIONAL_SET = `
if ARGV[2] == "new" then
  if redis.call("EXISTS", KEYS[1]) == 1 then return 0 end
elseif ARGV[2] ~= "" then
  if redis.call("GET", KEYS[2]) ~= ARGV[2] then return 0 end
end
redis.call("SET", KEYS[1], ARGV[1])
return redis.call("INCR", KEYS[2])`;
const CHUNK = 512 * 1024;

export class RedisRestStorage {
  constructor(url, token, prefix = "myauto:") {
    this.url = url.replace(/\/+$/, "");
    this.token = token;
    this.prefix = prefix;
  }

  async command(path, body) {
    const res = await fetch(`${this.url}${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) throw new Error(`Storage error: ${data.error || res.status}`);
    return data;
  }

  run = async (...args) => (await this.command("", args)).result;

  async pipeline(commands) {
    const results = await this.command("/pipeline", commands);
    for (const r of results) if (r.error) throw new Error(`Storage error: ${r.error}`);
    return results.map((r) => r.result);
  }

  k = (key) => this.prefix + key;

  async getJSON(key) {
    const [text, version] = await this.run("MGET", this.k(key), this.k(`${key}:v`));
    return text === null ? null : { data: JSON.parse(text), etag: String(version ?? "0") };
  }

  async setJSON(key, data, conditions = {}) {
    const cond = conditions.onlyIfNew ? "new" : conditions.onlyIfMatch ? String(conditions.onlyIfMatch) : "";
    const r = await this.run("EVAL", CONDITIONAL_SET, "2", this.k(key), this.k(`${key}:v`), JSON.stringify(data), cond);
    return Number(r) > 0;
  }

  async getBytes(key) {
    const meta = await this.run("GET", this.k(`${key}:meta`));
    if (meta === null) return null;
    const { chunks, ...metadata } = JSON.parse(meta);
    const parts = await this.pipeline(Array.from({ length: chunks }, (_, i) => ["GET", this.k(`${key}:${i}`)]));
    return { data: Buffer.concat(parts.map((p) => Buffer.from(p || "", "base64"))), metadata };
  }

  async setBytes(key, data, metadata = {}) {
    const buf = Buffer.from(data);
    const chunks = Math.max(1, Math.ceil(buf.length / CHUNK));
    for (let i = 0; i < chunks; i++) {
      await this.run("SET", this.k(`${key}:${i}`), buf.subarray(i * CHUNK, (i + 1) * CHUNK).toString("base64"));
    }
    await this.run("SET", this.k(`${key}:meta`), JSON.stringify({ ...metadata, chunks }));  // written last = complete
  }

  async delete(key) {
    const meta = await this.run("GET", this.k(`${key}:meta`));
    const chunks = meta ? JSON.parse(meta).chunks : 0;
    await this.run("DEL", this.k(key), this.k(`${key}:v`), this.k(`${key}:meta`),
      ...Array.from({ length: chunks }, (_, i) => this.k(`${key}:${i}`)));
  }
}
