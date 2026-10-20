// Vercel function serving the whole MyAuto Email API. vercel.json rewrites /api/* and /uploads/*
// here and passes the original path in ?__path=, because rewrites change the request URL.
import nodemailer from "nodemailer";

import { createApp } from "../lib/app.mjs";
import { RedisRestStorage } from "../lib/storage.mjs";

let handle;

function app() {
  // Vercel's Upstash integration sets KV_REST_API_*; a direct Upstash setup uses UPSTASH_REDIS_REST_*.
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  return (handle ||= createApp({
    storage: new RedisRestStorage(url, token),
    createTransport: (options) => nodemailer.createTransport(options),
    appPassword: process.env.MAILER_APP_PASSWORD || "",
  }));
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const path = url.searchParams.get("__path");
    if (path?.startsWith("/")) {
      url.searchParams.delete("__path");
      url.pathname = path;
    }
    const h = app();
    if (!h) {
      return Response.json({ setup: true, error: "Storage is not connected yet. In Vercel open your project > Storage, " +
        "add Upstash for Redis (free) and connect it to this project, then redeploy." }, { status: 503 });
    }
    // Rebuild the request on the original path; the body is passed through untouched.
    const init = { method: request.method, headers: request.headers };
    if (!["GET", "HEAD"].includes(request.method)) Object.assign(init, { body: request.body, duplex: "half" });
    return h(new Request(url, init));
  },
};
