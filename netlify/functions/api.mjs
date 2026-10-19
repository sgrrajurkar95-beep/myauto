// Netlify function serving the whole MyAuto Email API (/api/*) and uploaded images (/uploads/*).
import { getStore } from "@netlify/blobs";
import nodemailer from "nodemailer";

import { createApp } from "../../lib/app.mjs";
import { BlobStorage } from "../../lib/storage.mjs";

let handle;

export default async (request) => {
  handle ||= createApp({
    storage: new BlobStorage(getStore({ name: "myauto", consistency: "strong" })),
    createTransport: (options) => nodemailer.createTransport(options),
    appPassword: process.env.MAILER_APP_PASSWORD || "",
  });
  return handle(request);
};

export const config = { path: ["/api/*", "/uploads/*"] };
