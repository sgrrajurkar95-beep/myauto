"use strict";

const CSRF = document.querySelector('meta[name="csrf-token"]').content;
const $ = (sel) => document.querySelector(sel);

// ---------- helpers ----------
async function api(path, { method = "GET", json, form } = {}) {
  const opts = { method, headers: { "X-CSRF-Token": CSRF } };
  if (json !== undefined) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(json);
  } else if (form) {
    opts.body = form;
  }
  const res = await fetch(path, opts);
  let data = {};
  try { data = await res.json(); } catch (_) { /* non-JSON */ }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

let toastTimer;
function toast(msg, kind = "ok") {
  const t = $("#toast");
  t.textContent = msg;
  t.className = kind;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), kind === "error" ? 7000 : 3500);
}

function guard(fn) {
  return async (...args) => {
    try { await fn(...args); } catch (e) { toast(e.message, "error"); }
  };
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (k === "className") node.className = v;
    else node.setAttribute(k, v);
  }
  for (const c of children) node.append(c);
  return node;
}

function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

// ---------- tabs ----------
function showTab(name) {
  document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  document.querySelectorAll(".panel").forEach((p) => p.classList.toggle("active", p.id === `tab-${name}`));
  if (name === "send") refreshSendTab();
  if (name === "compose") renderPreview();
  if (name === "settings") loadSettings();
}
document.querySelectorAll(".tab").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));

// ---------- contacts ----------
let contacts = [];
const excluded = new Set(JSON.parse(localStorage.getItem("excluded") || "[]"));
const saveExcluded = () => localStorage.setItem("excluded", JSON.stringify([...excluded]));
const selectedContacts = () => contacts.filter((c) => !excluded.has(c.id));

async function loadContacts() {
  contacts = (await api("/api/contacts")).contacts;
  renderContacts();
}

function renderContacts() {
  const q = $("#contact-search").value.trim().toLowerCase();
  const rows = $("#contact-rows");
  rows.replaceChildren();
  const shown = contacts.filter((c) => !q || c.email.includes(q) || c.name.toLowerCase().includes(q));
  for (const c of shown.slice(0, 1000)) {
    const cb = el("input", { type: "checkbox" });
    cb.checked = !excluded.has(c.id);
    cb.addEventListener("change", () => {
      cb.checked ? excluded.delete(c.id) : excluded.add(c.id);
      saveExcluded();
      updateCount();
    });
    const del = el("button", { className: "icon danger", title: "Delete contact" }, "✕");
    del.addEventListener("click", guard(async () => {
      await api("/api/contacts/delete", { method: "POST", json: { ids: [c.id] } });
      await loadContacts();
    }));
    rows.append(el("tr", {}, el("td", {}, cb), el("td", {}, c.email), el("td", {}, c.name), el("td", {}, del)));
  }
  if (shown.length > 1000) {
    rows.append(el("tr", {}, el("td", { colspan: "4", className: "muted" }, `…and ${shown.length - 1000} more (use search)`)));
  }
  if (!contacts.length) {
    rows.append(el("tr", {}, el("td", { colspan: "4", className: "muted" }, "No contacts yet. Import a file or add some above.")));
  }
  updateCount();
}

function updateCount() {
  const sel = selectedContacts().length;
  $("#contact-count").textContent = sel === contacts.length ? contacts.length : `${sel} of ${contacts.length} selected`;
  $("#select-all").checked = contacts.length > 0 && sel === contacts.length;
}

function reportAdded(r) {
  let msg = `Added ${r.added} contact${r.added === 1 ? "" : "s"}.`;
  if (r.duplicates) msg += ` ${r.duplicates} already in your list.`;
  if (r.invalid && r.invalid.length) msg += ` Skipped ${r.invalid.length} invalid: ${r.invalid.slice(0, 5).join(", ")}${r.invalid.length > 5 ? "…" : ""}`;
  toast(msg, r.invalid && r.invalid.length ? "warn" : "ok");
}

$("#import-form").addEventListener("submit", guard(async (e) => {
  e.preventDefault();
  const file = $("#import-file").files[0];
  if (!file) return;
  const form = new FormData();
  form.append("file", file);
  reportAdded(await api("/api/contacts/import", { method: "POST", form }));
  $("#import-file").value = "";
  await loadContacts();
}));

$("#manual-add").addEventListener("click", guard(async () => {
  const text = $("#manual-text").value;
  if (!text.trim()) return;
  reportAdded(await api("/api/contacts/manual", { method: "POST", json: { text } }));
  $("#manual-text").value = "";
  await loadContacts();
}));

$("#delete-all").addEventListener("click", guard(async () => {
  if (!contacts.length || !confirm(`Delete all ${contacts.length} contacts? This cannot be undone.`)) return;
  await api("/api/contacts/delete", { method: "POST", json: { all: true } });
  excluded.clear();
  saveExcluded();
  await loadContacts();
}));

$("#select-all").addEventListener("change", (e) => {
  if (e.target.checked) excluded.clear();
  else contacts.forEach((c) => excluded.add(c.id));
  saveExcluded();
  renderContacts();
});
$("#contact-search").addEventListener("input", renderContacts);

// ---------- editor ----------
let design = { accent: "#2563eb", blocks: [] };
const BLOCK_TITLES = { heading: "Heading", text: "Text", image: "Image", button: "Button", divider: "Divider" };
const NEW_BLOCK = {
  heading: () => ({ type: "heading", text: "", align: "left" }),
  text: () => ({ type: "text", text: "", align: "left" }),
  image: () => ({ type: "image", src: "", alt: "", link: "", width: 100, align: "center" }),
  button: () => ({ type: "button", text: "Learn more", url: "", color: design.accent || "#2563eb", align: "left" }),
  divider: () => ({ type: "divider" }),
};

const saveDraft = debounce(guard(async () => {
  await api("/api/draft", { method: "POST", json: { subject: $("#subject").value, design } });
  $("#save-state").textContent = "All changes saved automatically.";
}), 600);

function changed() {
  $("#save-state").textContent = "Saving…";
  saveDraft();
  renderPreviewSoon();
}

function field(label, input) {
  return el("label", {}, label, input);
}

function textInput(block, key, { multiline = false, placeholder = "", type = "text" } = {}) {
  const input = multiline ? el("textarea", { rows: "4", placeholder }) : el("input", { type, placeholder });
  input.value = block[key] ?? "";
  input.addEventListener("input", () => { block[key] = input.value; changed(); });
  return input;
}

function alignSelect(block) {
  const s = el("select", {}, ...["left", "center", "right"].map((a) => el("option", { value: a }, a[0].toUpperCase() + a.slice(1))));
  s.value = block.align || "left";
  s.addEventListener("change", () => { block.align = s.value; changed(); });
  return field("Align", s);
}

function blockBody(block) {
  const body = [];
  if (block.type === "heading") {
    body.push(textInput(block, "text", { placeholder: "Heading text" }), alignSelect(block));
  } else if (block.type === "text") {
    body.push(textInput(block, "text", { multiline: true, placeholder: "Your message… (**bold**, *italic*)" }), alignSelect(block));
  } else if (block.type === "button") {
    const color = el("input", { type: "color" });
    color.value = block.color || "#2563eb";
    color.addEventListener("input", () => { block.color = color.value; changed(); });
    body.push(
      el("div", { className: "grid2 tight" },
        field("Button text", textInput(block, "text")),
        field("Link (website, or email address)", textInput(block, "url", { placeholder: "https://yourshop.com/sale" }))),
      el("div", { className: "grid2 tight" }, field("Colour", color), alignSelect(block)),
    );
  } else if (block.type === "image") {
    const thumb = el("img", { className: "thumb", alt: "" });
    const updateThumb = () => {
      thumb.hidden = !block.src;
      if (block.src) thumb.src = `/uploads/${block.src}`;
    };
    updateThumb();
    const file = el("input", { type: "file", accept: "image/png,image/jpeg,image/gif,image/webp" });
    file.addEventListener("change", guard(async () => {
      if (!file.files[0]) return;
      const form = new FormData();
      form.append("image", file.files[0]);
      const r = await api("/api/upload", { method: "POST", form });
      block.src = r.src;
      updateThumb();
      changed();
    }));
    const width = el("input", { type: "range", min: "20", max: "100", step: "5" });
    width.value = block.width || 100;
    width.addEventListener("input", () => { block.width = Number(width.value); changed(); });
    body.push(
      el("div", { className: "row" }, thumb, field("Upload image (max 5 MB)", file)),
      el("div", { className: "grid2 tight" },
        field("Click-through link (optional)", textInput(block, "link", { placeholder: "https://…" })),
        field("Description (for screen readers)", textInput(block, "alt"))),
      el("div", { className: "grid2 tight" }, field("Width", width), alignSelect(block)),
    );
  } else if (block.type === "divider") {
    body.push(el("p", { className: "muted small" }, "A thin line to separate sections."));
  }
  return body;
}

function renderBlocks() {
  const wrap = $("#blocks");
  wrap.replaceChildren();
  design.blocks.forEach((block, i) => {
    const node = $("#tpl-block").content.firstElementChild.cloneNode(true);
    node.querySelector(".block-title").textContent = BLOCK_TITLES[block.type] || block.type;
    node.querySelector(".block-body").append(...blockBody(block));
    node.querySelector('[data-act="up"]').disabled = i === 0;
    node.querySelector('[data-act="down"]').disabled = i === design.blocks.length - 1;
    node.querySelector(".block-head").addEventListener("click", (e) => {
      const act = e.target.dataset.act;
      if (!act) return;
      if (act === "remove") {
        if (!confirm("Remove this block?")) return;
        design.blocks.splice(i, 1);
      } else {
        const j = act === "up" ? i - 1 : i + 1;
        [design.blocks[i], design.blocks[j]] = [design.blocks[j], design.blocks[i]];
      }
      renderBlocks();
      changed();
    });
    wrap.append(node);
  });
}

document.querySelectorAll("[data-add]").forEach((b) =>
  b.addEventListener("click", () => {
    design.blocks.push(NEW_BLOCK[b.dataset.add]());
    renderBlocks();
    changed();
    $("#blocks").lastElementChild?.scrollIntoView({ behavior: "smooth", block: "center" });
  }));
$("#subject").addEventListener("input", changed);

async function loadDraft() {
  const d = await api("/api/draft");
  $("#subject").value = d.subject || "";
  design = d.design || design;
  design.blocks = design.blocks || [];
  renderBlocks();
}

async function previewInto(iframe, name) {
  const r = await api("/api/preview", { method: "POST", json: { subject: $("#subject").value, design, name } });
  iframe.srcdoc = r.html;
  return r;
}

const renderPreview = guard(async () => {
  if ($("#tab-compose").classList.contains("active")) await previewInto($("#live-preview"), "Jane");
});
const renderPreviewSoon = debounce(renderPreview, 400);

// ---------- send ----------
let smtpInfo = {};

async function refreshSendTab() {
  const s = await api("/api/settings");
  smtpInfo = s;
  const cfg = s.smtp;
  const from = cfg.from_email || cfg.username;
  $("#sum-from").textContent = from ? `${cfg.from_name ? cfg.from_name + " " : ""}<${from}>` : "Not set up";
  $("#sum-subject").textContent = $("#subject").value || "(no subject)";
  const n = selectedContacts().length;
  $("#sum-recipients").textContent = `${n} contact${n === 1 ? "" : "s"}`;
  $("#sum-quota").textContent = `${s.usage.left >= 1e9 ? "no limit" : s.usage.left + " emails available now"} ` +
    `(max ${s.limits.per_hour || "∞"}/hour, ${s.limits.per_day || "∞"}/day)`;
  const warn = [];
  if (!cfg.host || !from) warn.push("Set up your email account in Settings.");
  if (!$("#subject").value.trim()) warn.push("Your email has no subject.");
  if (!n) warn.push("No contacts selected.");
  if (n > s.usage.left) warn.push(`Only ${s.usage.left} can be sent right now because of your sending limits. ` +
    "The rest will wait and you can resume them later.");
  $("#sum-warning").hidden = !warn.length;
  $("#sum-warning").textContent = warn.join(" ");
  if (!$("#test-to").value) $("#test-to").value = from || "";
  const r = await previewInto($("#send-preview"), $("#preview-name").value);
  $("#preview-subject").textContent = r.subject;
  await Promise.all([loadCampaigns(), pollJob()]);
}

$("#preview-name").addEventListener("input", debounce(guard(async () => {
  const r = await previewInto($("#send-preview"), $("#preview-name").value);
  $("#preview-subject").textContent = r.subject;
}), 300));

$("#send-test").addEventListener("click", guard(async (e) => {
  e.target.disabled = true;
  try {
    const r = await api("/api/send-test", { method: "POST", json: { to: $("#test-to").value, subject: $("#subject").value, design } });
    toast(r.message);
  } finally { e.target.disabled = false; }
}));

$("#send-all").addEventListener("click", guard(async () => {
  const list = selectedContacts();
  if (!list.length) return toast("No contacts selected.", "error");
  if (!confirm(`Send "${$("#subject").value}" to ${list.length} contact${list.length === 1 ? "" : "s"}?`)) return;
  await api("/api/send", { method: "POST", json: { subject: $("#subject").value, design, contact_ids: list.map((c) => c.id) } });
  toast("Sending started.");
  pollJob();
}));

$("#stop-send").addEventListener("click", guard(async () => {
  await api("/api/job/stop", { method: "POST" });
}));

let pollTimer;
async function pollJob() {
  clearTimeout(pollTimer);
  const { job } = await api("/api/job");
  const card = $("#progress-card");
  if (!job) { card.hidden = true; return; }
  card.hidden = false;
  const done = job.sent + job.failed;
  $("#progress-bar").style.width = `${job.total ? Math.round((100 * done) / job.total) : 100}%`;
  $("#progress-bar").className = job.state === "error" ? "error" : job.state === "running" ? "" : "done";
  $("#progress-text").textContent = job.message;
  $("#stop-send").hidden = job.state !== "running";
  $("#send-all").disabled = job.state === "running";
  if (job.state === "running") pollTimer = setTimeout(guard(pollJob), 1500);
  else loadCampaigns();
}

async function loadCampaigns() {
  const { campaigns } = await api("/api/campaigns");
  const rows = $("#campaign-rows");
  rows.replaceChildren();
  for (const c of campaigns) {
    const actions = el("td", {});
    if (c.pending) {
      actions.append(el("button", { className: "small-btn", onclick: guard(async () => {
        await api(`/api/campaigns/${c.id}/resume`, { method: "POST", json: {} });
        toast("Resumed sending.");
        pollJob();
      }) }, "Resume"));
    }
    if (c.failed) {
      actions.append(el("button", { className: "small-btn", onclick: guard(async () => {
        const { failed } = await api(`/api/campaigns/${c.id}/failed`);
        alert(failed.map((f) => `${f.email}: ${f.error}`).join("\n"));
      }) }, "Why failed?"));
      actions.append(el("button", { className: "small-btn", onclick: guard(async () => {
        await api(`/api/campaigns/${c.id}/resume`, { method: "POST", json: { retry_failed: true } });
        toast("Retrying failed emails.");
        pollJob();
      }) }, "Retry failed"));
    }
    rows.append(el("tr", {},
      el("td", {}, c.created.slice(0, 16)), el("td", {}, c.subject),
      el("td", {}, String(c.sent || 0)), el("td", {}, String(c.failed || 0)), el("td", {}, String(c.pending || 0)), actions));
  }
  if (!campaigns.length) rows.append(el("tr", {}, el("td", { colspan: "6", className: "muted" }, "Nothing sent yet.")));
}

// ---------- settings ----------
const smtpFields = {
  host: "#smtp-host", port: "#smtp-port", security: "#smtp-security", username: "#smtp-username",
  from_name: "#smtp-from-name", from_email: "#smtp-from-email", reply_to: "#smtp-reply-to",
};
let presets = {};

async function loadSettings() {
  const s = await api("/api/settings");
  presets = s.presets;
  const sel = $("#smtp-preset");
  sel.replaceChildren(...Object.entries(presets).map(([k, p]) => el("option", { value: k }, p.label)));
  sel.value = s.smtp.preset || "gmail";
  for (const [k, q] of Object.entries(smtpFields)) $(q).value = s.smtp[k] ?? "";
  if (!s.smtp.host) applyPreset(false);
  $("#preset-hint").textContent = presets[sel.value]?.hint || "";
  $("#smtp-password").value = "";
  $("#smtp-password").placeholder = s.smtp.has_password ? "•••••••• (saved – leave blank to keep)" : "";
  $("#lim-hour").value = s.limits.per_hour;
  $("#lim-day").value = s.limits.per_day;
  $("#lim-delay").value = s.limits.delay_seconds;
  $("#usage").textContent = `Sent in the last hour: ${s.usage.last_hour} · last 24 hours: ${s.usage.last_day}. Set 0 for no limit.`;
  $("#footer-text").value = s.footer;
}

function applyPreset(withLimits) {
  const p = presets[$("#smtp-preset").value];
  if (!p) return;
  $("#preset-hint").textContent = p.hint;
  if (p.host) $("#smtp-host").value = p.host;
  $("#smtp-port").value = p.port;
  $("#smtp-security").value = p.security;
  if (withLimits) {
    $("#lim-hour").value = p.per_hour;
    $("#lim-day").value = p.per_day;
    toast("Server details and suggested limits filled in. Remember to save both sections.", "warn");
  }
}
$("#smtp-preset").addEventListener("change", () => applyPreset(true));

function smtpFormData() {
  const data = { preset: $("#smtp-preset").value, password: $("#smtp-password").value };
  for (const [k, q] of Object.entries(smtpFields)) data[k] = $(q).value;
  return data;
}

$("#smtp-test").addEventListener("click", guard(async (e) => {
  e.target.disabled = true;
  e.target.textContent = "Testing…";
  try {
    toast((await api("/api/smtp/test", { method: "POST", json: smtpFormData() })).message);
  } finally {
    e.target.disabled = false;
    e.target.textContent = "Test connection";
  }
}));

$("#smtp-form").addEventListener("submit", guard(async (e) => {
  e.preventDefault();
  await api("/api/settings", { method: "POST", json: { smtp: smtpFormData() } });
  toast("Email account saved.");
  await loadSettings();
}));

$("#limits-form").addEventListener("submit", guard(async (e) => {
  e.preventDefault();
  await api("/api/settings", { method: "POST", json: { limits: {
    per_hour: $("#lim-hour").value, per_day: $("#lim-day").value, delay_seconds: $("#lim-delay").value } } });
  toast("Limits saved.");
  await loadSettings();
}));

$("#footer-form").addEventListener("submit", guard(async (e) => {
  e.preventDefault();
  await api("/api/settings", { method: "POST", json: { footer: $("#footer-text").value } });
  toast("Footer saved.");
}));

// ---------- start ----------
guard(async () => {
  await Promise.all([loadContacts(), loadDraft()]);
  const s = await api("/api/settings");
  if (!s.smtp.host) {
    showTab("settings");
    toast("Welcome! Start by connecting your business email account.", "warn");
  }
})();
