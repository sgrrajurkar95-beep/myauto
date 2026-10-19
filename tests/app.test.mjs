import assert from "node:assert/strict";
import { test } from "node:test";

import { createApp } from "../lib/app.mjs";
import { MemoryStorage } from "../lib/storage.mjs";

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
const DESIGN = { blocks: [
  { type: "heading", text: "Hi {{name}}" },
  { type: "button", text: "Shop", url: "https://shop.example.com" },
] };

function fakeSmtp() {
  const smtp = { sent: [], refuse: new Set(), failLogin: false, logins: [] };
  smtp.createTransport = (options) => ({
    options,
    async verify() {
      smtp.logins.push(options.auth?.pass);
      if (smtp.failLogin) throw Object.assign(new Error("Invalid login"), { code: "EAUTH", response: "535 Bad credentials" });
    },
    async sendMail(msg) {
      const to = typeof msg.to === "string" ? msg.to : msg.to.address;
      if (smtp.refuse.has(to)) {
        throw Object.assign(new Error("Can't send mail - all recipients were rejected"),
          { code: "EENVELOPE", rejected: [to], response: "550 No such user" });
      }
      smtp.sent.push(msg);
    },
    close() {},
  });
  return smtp;
}

async function setup({ appPassword = "letmein" } = {}) {
  const storage = new MemoryStorage();
  const smtp = fakeSmtp();
  const clock = { t: 1.7e12 };
  const handle = createApp({ storage, createTransport: smtp.createTransport, appPassword, secureCookies: false,
    now: () => clock.t, sleep: async (ms) => { clock.t += ms; } });
  const call = (path, init = {}) => handle(new Request(`http://app.test${path}`, init));

  const form = new FormData();
  form.append("password", appPassword);
  const login = await call("/api/login", { method: "POST", body: form });
  const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
  const csrf = cookie ? (await (await call("/api/session", { headers: { cookie } })).json()).csrf : "";
  const headers = { cookie, "x-csrf-token": csrf };

  const ctx = {
    storage, smtp, clock, call, cookie,
    get: async (path) => (await call(path, { headers })).json(),
    post: (path, data) => call(path, data instanceof FormData
      ? { method: "POST", headers, body: data }
      : { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(data ?? {}) }),
    async configure(limits = {}) {
      const r = await ctx.post("/api/settings", {
        smtp: { host: "smtp.example.com", port: 587, security: "starttls", username: "shop@example.com",
          password: "s3cret!", from_name: "My Shop" },
        limits: { per_hour: 100, per_day: 500, delay_seconds: 0, ...limits },
      });
      assert.equal(r.status, 200);
    },
    async runJob(maxSteps = 50) {
      let job;
      for (let i = 0; i < maxSteps; i++) {
        ({ job } = await ctx.get("/api/job"));
        if (job?.state !== "running") return job;
        await ctx.post(`/api/campaigns/${job.campaign_id}/step`);
      }
      return job;
    },
  };
  return ctx;
}

test("needs MAILER_APP_PASSWORD, a login and a CSRF token", async () => {
  const unset = await setup({ appPassword: "" });
  const r = await unset.call("/api/contacts");
  assert.equal(r.status, 503);
  assert.match((await r.json()).error, /MAILER_APP_PASSWORD/);

  const ctx = await setup();
  assert.equal((await ctx.call("/api/contacts")).status, 401);
  const wrong = new FormData();
  wrong.append("password", "nope");
  const bad = await ctx.call("/api/login", { method: "POST", body: wrong });
  assert.equal(bad.headers.get("location"), "/login.html?error=1");
  assert.ok(ctx.cookie.startsWith("myauto_session="));
  const noToken = await ctx.call("/api/draft", { method: "POST", headers: { cookie: ctx.cookie }, body: "{}" });
  assert.equal(noToken.status, 403);
  assert.equal((await ctx.post("/api/draft", { subject: "Hi" })).status, 200);
});

test("SMTP password is encrypted and never returned", async () => {
  const ctx = await setup();
  await ctx.configure();
  const s = await ctx.get("/api/settings");
  assert.equal(s.smtp.has_password, true);
  assert.equal(s.smtp.password, undefined);
  const raw = JSON.stringify([...ctx.storage.json.values()]);
  assert.ok(!raw.includes("s3cret!"));
});

test("contacts: import a CSV and add manually, skipping duplicates", async () => {
  const ctx = await setup();
  const form = new FormData();
  form.append("file", new Blob(["email,name\nann@x.com,Ann\nbob@x.com,Bob\n"]), "list.csv");
  const r = await (await ctx.post("/api/contacts/import", form)).json();
  assert.deepEqual([r.added, r.duplicates], [2, 0]);
  const m = await (await ctx.post("/api/contacts/manual", { text: "ann@x.com\ncat@x.com, Cat\nnope" })).json();
  assert.deepEqual([m.added, m.duplicates, m.invalid], [1, 1, ["nope"]]);
  const { contacts } = await ctx.get("/api/contacts");
  assert.deepEqual(contacts.map((c) => c.email), ["cat@x.com", "bob@x.com", "ann@x.com"]);
  await ctx.post("/api/contacts/delete", { ids: [contacts[0].id] });
  assert.equal((await ctx.get("/api/contacts")).contacts.length, 2);
});

test("image upload accepts real images only and serves them back", async () => {
  const ctx = await setup();
  const bad = new FormData();
  bad.append("image", new Blob(["<svg/>"]), "x.svg");
  assert.equal((await ctx.post("/api/upload", bad)).status, 400);
  const good = new FormData();
  good.append("image", new Blob([PNG]), "x.png");
  const { src, url } = await (await ctx.post("/api/upload", good)).json();
  assert.match(src, /^[a-f0-9]{32}\.png$/);
  const img = await ctx.call(url);
  assert.equal(img.headers.get("content-type"), "image/png");
  assert.equal(Buffer.from(await img.arrayBuffer()).length, PNG.length);
});

test("campaign: one email per recipient, inline image, rejected address recorded", async () => {
  const ctx = await setup();
  await ctx.configure();
  const up = new FormData();
  up.append("image", new Blob([PNG]), "x.png");
  const { src } = await (await ctx.post("/api/upload", up)).json();
  await ctx.post("/api/contacts/manual", { text: "ann@x.com, Ann\nbob@x.com\nbad@x.com" });
  ctx.smtp.refuse.add("bad@x.com");
  const design = { blocks: [...DESIGN.blocks, { type: "image", src }] };
  const r = await ctx.post("/api/send", { subject: "Sale for {{name}}", design });
  assert.equal(r.status, 200, await r.clone().text());

  const job = await ctx.runJob();
  assert.deepEqual([job.state, job.sent, job.failed], ["done", 2, 1]);
  assert.equal(ctx.smtp.sent.length, 2);
  const ann = ctx.smtp.sent.find((m) => m.to.address === "ann@x.com");
  assert.equal(ann.subject, "Sale for Ann");
  assert.ok(ann.html.includes(`cid:${src.split(".")[0]}@mailer`));
  assert.equal(ann.attachments[0].cid, `${src.split(".")[0]}@mailer`);
  assert.match(ann.headers["List-Unsubscribe"], /^<mailto:shop@example.com/);
  const { failed } = await ctx.get(`/api/campaigns/${job.campaign_id}/failed`);
  assert.match(failed[0].error, /Address rejected: 550/);
});

test("sending limit pauses the campaign and resume finishes it", async () => {
  const ctx = await setup();
  await ctx.configure({ per_hour: 2 });
  await ctx.post("/api/contacts/manual", { text: "a@x.com\nb@x.com\nc@x.com" });
  await ctx.post("/api/send", { subject: "Hi", design: DESIGN });
  let job = await ctx.runJob();
  assert.deepEqual([job.state, job.sent, job.pending], ["limit", 2, 1]);
  assert.equal((await ctx.post(`/api/campaigns/${job.campaign_id}/resume`, {})).status, 200);
  assert.equal((await ctx.runJob()).state, "limit");  // still within the same hour

  ctx.clock.t += 3601e3;
  await ctx.post(`/api/campaigns/${job.campaign_id}/resume`, {});
  job = await ctx.runJob();
  assert.deepEqual([job.state, job.sent], ["done", 3]);
  assert.equal(ctx.smtp.sent.length, 3);
});

test("a step waits between emails and hands the rest of the wait to the browser", async () => {
  const ctx = await setup();
  await ctx.configure({ delay_seconds: 3 });
  await ctx.post("/api/contacts/manual", { text: "a@x.com\nb@x.com\nc@x.com" });
  const { campaign_id } = await (await ctx.post("/api/send", { subject: "Hi", design: DESIGN })).json();
  const r = await (await ctx.post(`/api/campaigns/${campaign_id}/step`)).json();
  assert.equal(r.job.sent, 2);  // second email after a 3 s pause; a third would pass the 5 s step budget
  assert.equal(r.wait_ms, 3000);
});

test("two steps at the same time never send an email twice", async () => {
  const ctx = await setup();
  await ctx.configure();
  await ctx.post("/api/contacts/manual", { text: "a@x.com\nb@x.com\nc@x.com\nd@x.com" });
  const { campaign_id } = await (await ctx.post("/api/send", { subject: "Hi", design: DESIGN })).json();
  await Promise.all([1, 2, 3].map(() => ctx.post(`/api/campaigns/${campaign_id}/step`)));
  await ctx.runJob();
  assert.equal(ctx.smtp.sent.length, 4);
  assert.equal(new Set(ctx.smtp.sent.map((m) => m.to)).size, 4);
});

test("stop keeps the remaining emails for later", async () => {
  const ctx = await setup();
  await ctx.configure();
  await ctx.post("/api/contacts/manual", { text: "a@x.com\nb@x.com" });
  await ctx.post("/api/send", { subject: "Hi", design: DESIGN });
  await ctx.post("/api/job/stop");
  const job = await ctx.runJob();
  assert.deepEqual([job.state, job.pending], ["stopped", 2]);
  assert.equal(ctx.smtp.sent.length, 0);
});

test("sending needs an account, a subject and recipients", async () => {
  const ctx = await setup();
  await ctx.post("/api/contacts/manual", { text: "a@x.com" });
  const r = await ctx.post("/api/send", { subject: "Hi", design: DESIGN });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /Settings/);
  await ctx.configure();
  assert.match((await (await ctx.post("/api/send", { subject: " ", design: DESIGN })).json()).error, /subject/);
  assert.match((await (await ctx.post("/api/send", { subject: "Hi", design: DESIGN, contact_ids: [] })).json()).error, /recipients/);
});

test("connect saves the account only after a successful login", async () => {
  const ctx = await setup();
  const account = { preset: "gmail", host: "smtp.gmail.com", port: "587", security: "starttls",
    username: "shop@gmail.com", password: "abcd efgh ijkl mnop", from_name: "My Shop" };
  ctx.smtp.failLogin = true;
  const r = await ctx.post("/api/smtp/connect", account);
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /Login failed/);
  assert.equal((await ctx.get("/api/settings")).smtp.host, undefined);

  ctx.smtp.failLogin = false;
  assert.equal((await ctx.post("/api/smtp/connect", account)).status, 200);
  assert.equal(ctx.smtp.logins.at(-1), "abcdefghijklmnop");  // spaces removed from Gmail app passwords
  const { smtp } = await ctx.get("/api/settings");
  assert.deepEqual([smtp.host, smtp.has_password, smtp.from_name], ["smtp.gmail.com", true, "My Shop"]);

  await ctx.post("/api/smtp/disconnect");
  assert.deepEqual((await ctx.get("/api/settings")).smtp, { has_password: false });
});

test("test email goes to one address with [TEST] in the subject", async () => {
  const ctx = await setup();
  await ctx.configure();
  const r = await ctx.post("/api/send-test", { to: "me@x.com", subject: "Hi", design: DESIGN });
  assert.equal(r.status, 200);
  assert.deepEqual([ctx.smtp.sent[0].to, ctx.smtp.sent[0].subject], ["me@x.com", "[TEST] Hi"]);
});
