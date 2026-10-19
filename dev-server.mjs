// Run MyAuto Email on your own computer:  npm install && npm start  ->  http://127.0.0.1:5050
// Data is kept in ./data. Set MAILER_APP_PASSWORD to require a login.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import nodemailer from "nodemailer";

import { createApp } from "./lib/app.mjs";
import { FileStorage } from "./lib/storage.mjs";

const root = path.dirname(fileURLToPath(import.meta.url));
const host = process.env.MAILER_HOST || "127.0.0.1";
const port = Number(process.env.MAILER_PORT || 5050);
const appPassword = process.env.MAILER_APP_PASSWORD || "";
const local = ["127.0.0.1", "localhost"].includes(host);
if (!local && !appPassword) {
  console.error("Refusing to listen on a network address without MAILER_APP_PASSWORD set.");
  process.exit(1);
}

const handle = createApp({
  storage: new FileStorage(path.resolve(process.env.MAILER_DATA_DIR || path.join(root, "data"))),
  createTransport: (options) => nodemailer.createTransport(options),
  appPassword,
  loginRequired: Boolean(appPassword),
  secureCookies: false,
});

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };
const publicDir = path.join(root, "public");

createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  let response;
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/uploads/")) {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = ["GET", "HEAD"].includes(req.method) ? undefined : Buffer.concat(chunks);
    response = await handle(new Request(url, { method: req.method, headers: req.headers, body }));
  } else {
    const file = path.join(publicDir, path.normalize(url.pathname === "/" ? "/index.html" : url.pathname));
    try {
      if (!file.startsWith(publicDir)) throw new Error("outside");
      response = new Response(await readFile(file), { headers: { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" } });
    } catch {
      response = new Response("Not found", { status: 404 });
    }
  }
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
}).listen(port, host, () => console.log(`MyAuto Email running: open http://${host}:${port} in your browser`));
