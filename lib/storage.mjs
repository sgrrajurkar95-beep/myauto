// Key/value storage behind one small interface, so the same app code runs on
// Netlify (Blobs), on your computer (files in ./data) and in tests (memory).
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

export class BlobStorage {
  constructor(store) {
    this.store = store;  // from getStore({ name, consistency: "strong" })
  }

  async getJSON(key) {
    const r = await this.store.getWithMetadata(key, { type: "json" });
    return r ? { data: r.data, etag: r.etag } : null;
  }

  async setJSON(key, data, conditions) {
    const r = await this.store.setJSON(key, data, conditions || {});
    return r?.modified !== false;
  }

  async getBytes(key) {
    const r = await this.store.getWithMetadata(key, { type: "arrayBuffer" });
    return r ? { data: Buffer.from(r.data), metadata: r.metadata || {} } : null;
  }

  async setBytes(key, data, metadata = {}) {
    await this.store.set(key, data, { metadata });
  }

  async delete(key) {
    await this.store.delete(key);
  }
}
