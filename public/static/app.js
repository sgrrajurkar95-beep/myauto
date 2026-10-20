"use strict";

let CSRF = "";
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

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
  if (res.status === 401 || res.status === 503) {
    location.replace("/login.html");
    throw new Error("Please log in.");
  }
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

function icon(name, cls = "i") {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", cls);
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}

function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

const store = {
  get(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch (_) { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (_) { /* storage unavailable */ }
  },
};

function avatar(text) {
  let h = 0;
  for (const ch of text) h = (h * 31 + ch.charCodeAt(0)) % 360;
  const a = el("span", { className: "avatar" }, (text.trim()[0] || "?"));
  a.style.background = `hsl(${h} 55% 48%)`;
  return a;
}

// ---------- navigation ----------
const PAGES = {
  home: ["Overview", "Your email at a glance"],
  contacts: ["Contacts", "Who will receive your email"],
  compose: ["Write email", "Build your message from simple blocks"],
  send: ["Review & send", "Check everything, send a test, then send"],
  settings: ["Settings", "Your email account, sending limits and footer"],
};

const SOON = {
  analytics: { icon: "chart", title: "Analytics", text: "See how your business is doing in one simple dashboard.",
    items: ["Sales and customer trends", "Email results over time", "Weekly summary reports"] },
  tasks: { icon: "tasks", title: "Task tracker", text: "Keep track of what your team needs to do, and when.",
    items: ["To-do lists and due dates", "Assign tasks to teammates", "Reminders by email"] },
  whatsapp: { icon: "chat", title: "WhatsApp automation", text: "Reach customers where they already chat.",
    items: ["Automatic replies", "Broadcast messages to customers", "Order and appointment reminders"] },
};

let currentPage = "home";

function go(page) {
  if (!PAGES[page]) page = "home";
  currentPage = page;
  $$(".page").forEach((p) => p.classList.toggle("active", p.id === `page-${page}`));
  $$(".page-link").forEach((b) => b.classList.toggle("active", b.dataset.page === page));
  $$(".app-link").forEach((b) => b.classList.toggle("active", b.dataset.app === "email"));
  const [title, sub] = PAGES[page];
  $("#page-title").textContent = title;
  $("#page-sub").textContent = sub;
  document.title = `${title} · MyAuto`;
  closeMenu();
  if (location.hash !== `#${page}`) history.replaceState(null, "", `#${page}`);
  window.scrollTo({ top: 0 });
  if (page === "home") guard(refreshHome)();
  if (page === "compose") renderPreview();
  if (page === "send") guard(refreshSendTab)();
  if (page === "settings") {
    $("#w3").hidden = true;  // the "You're connected" screen only shows right after connecting
    guard(loadSettings)();
  }
}

function showSoon(app) {
  const s = SOON[app];
  $$(".page").forEach((p) => p.classList.toggle("active", p.id === "page-soon"));
  $$(".page-link").forEach((b) => b.classList.remove("active"));
  $$(".app-link").forEach((b) => b.classList.toggle("active", b.dataset.app === app));
  $("#page-title").textContent = s.title;
  $("#page-sub").textContent = "Coming soon to MyAuto";
  $("#soon-icon").setAttribute("href", `#i-${s.icon}`);
  $("#soon-title").textContent = `${s.title} is on the way`;
  $("#soon-text").textContent = s.text;
  $("#soon-list").replaceChildren(...s.items.map((t) => el("li", {}, icon("check"), t)));
  closeMenu();
}

$$(".page-link").forEach((b) => b.addEventListener("click", () => go(b.dataset.page)));
$$(".app-link").forEach((b) => b.addEventListener("click", () => (b.dataset.app === "email" ? go("home") : showSoon(b.dataset.app))));
document.addEventListener("click", (e) => {
  const target = e.target.closest("[data-goto]");
  if (target) go(target.dataset.goto);
});
window.addEventListener("hashchange", () => go(location.hash.slice(1)));

function closeMenu() {
  $("#sidebar").classList.remove("open");
  $("#scrim").classList.remove("open");
}
$("#menu-btn").addEventListener("click", () => {
  $("#sidebar").classList.add("open");
  $("#scrim").classList.add("open");
});
$("#scrim").addEventListener("click", closeMenu);

// ---------- account status (sidebar pill) ----------
let settings = null;
const isConnected = () => Boolean(settings?.smtp.host && (settings.smtp.from_email || settings.smtp.username));
const fromAddress = () => settings?.smtp.from_email || settings?.smtp.username || "";

async function refreshStatus() {
  settings = await api("/api/settings");
  const ok = isConnected();
  $("#conn-pill").classList.toggle("ok", ok);
  $("#conn-title").textContent = ok ? "Connected" : "Not connected";
  $("#conn-sub").textContent = ok ? fromAddress() : "Click to connect your email";
  return settings;
}

// ---------- overview ----------
let campaigns = [];

function hasContent() {
  return design.blocks.some((b) => (b.type === "image" ? b.src : ["text", "heading", "button"].includes(b.type) && (b.text || "").trim()));
}

async function refreshHome() {
  await Promise.all([refreshStatus(), loadCampaigns()]);
  const steps = [
    { done: isConnected(), title: "Connect your email", text: "Link the business email you send from. Takes 2 minutes.", page: "settings", action: "Connect" },
    { done: contacts.length > 0, title: "Add contacts", text: "Import a CSV / Excel file or paste addresses.", page: "contacts", action: "Add contacts" },
    { done: Boolean($("#subject").value.trim()) && hasContent(), title: "Write your email", text: "Add a subject, text, images and buttons.", page: "compose", action: "Write" },
    { done: campaigns.some((c) => c.sent > 0), title: "Send it", text: "Send yourself a test first, then send to everyone.", page: "send", action: "Review & send" },
  ];
  const current = steps.findIndex((s) => !s.done);
  $("#steps").replaceChildren(...steps.map((s, i) => el("li", { className: `step${s.done ? " done" : ""}${i === current ? " current" : ""}` },
    el("span", { className: "step-num" }, s.done ? icon("check") : String(i + 1)),
    el("b", {}, s.title),
    el("p", {}, s.text),
    el("button", { className: `btn ${i === current ? "primary" : "ghost"}`, "data-goto": s.page }, s.done ? "Edit" : s.action))));
  $("#steps-done").textContent = steps.filter((s) => s.done).length;

  $("#st-contacts").textContent = contacts.length;
  $("#st-selected").textContent = selectedContacts().length;
  $("#st-sent").textContent = settings.usage.last_day;
  $("#st-left").textContent = settings.usage.left >= 1e9 ? "∞" : settings.usage.left;

  const list = $("#home-campaigns");
  list.replaceChildren(...campaigns.slice(0, 4).map((c) => el("div", { className: "list-item" },
    el("div", {}, el("b", {}, c.subject || "(no subject)"), el("div", { className: "muted small" }, c.created.slice(0, 16))),
    statusPills(c))));
  if (!campaigns.length) list.append(el("div", { className: "empty" }, "Nothing sent yet. Your sends will appear here."));
}

function statusPills(c) {
  const wrap = el("div", { className: "row" }, el("span", { className: "pill ok" }, `${c.sent || 0} sent`));
  if (c.failed) wrap.append(el("span", { className: "pill bad" }, `${c.failed} failed`));
  if (c.pending) wrap.append(el("span", { className: "pill wait" }, `${c.pending} waiting`));
  return wrap;
}

// ---------- contacts ----------
let contacts = [];
const excluded = new Set(store.get("excluded", []));
const saveExcluded = () => store.set("excluded", [...excluded]);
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
    const row = el("tr", {});
    const cb = el("input", { type: "checkbox", "aria-label": `Send to ${c.email}` });
    cb.checked = !excluded.has(c.id);
    row.classList.toggle("off", !cb.checked);
    cb.addEventListener("change", () => {
      cb.checked ? excluded.delete(c.id) : excluded.add(c.id);
      row.classList.toggle("off", !cb.checked);
      saveExcluded();
      updateCount();
    });
    const del = el("button", { className: "icon-btn danger", title: "Delete contact" }, icon("trash"));
    del.addEventListener("click", guard(async () => {
      await api("/api/contacts/delete", { method: "POST", json: { ids: [c.id] } });
      await loadContacts();
    }));
    const person = el("div", { className: "person" }, avatar(c.name || c.email),
      el("div", {}, el("span", {}, c.name || c.email), c.name ? el("span", { className: "muted" }, c.email) : ""));
    row.append(el("td", {}, cb), el("td", {}, person), el("td", {}, del));
    rows.append(row);
  }
  if (shown.length > 1000) {
    rows.append(el("tr", {}, el("td", { colspan: "3", className: "muted" }, `…and ${shown.length - 1000} more (use search)`)));
  }
  if (!contacts.length) {
    rows.append(el("tr", {}, el("td", { colspan: "3", className: "empty" }, "No contacts yet. Drop a file or paste addresses above.")));
  } else if (!shown.length) {
    rows.append(el("tr", {}, el("td", { colspan: "3", className: "empty" }, "No contacts match your search.")));
  }
  updateCount();
}

function updateCount() {
  const sel = selectedContacts().length;
  $("#contact-count").textContent = sel === contacts.length
    ? `${plural(contacts.length, "contact")} · all selected`
    : `${sel} of ${plural(contacts.length, "contact")} selected`;
  $("#select-all").checked = contacts.length > 0 && sel === contacts.length;
  $("#select-all").indeterminate = sel > 0 && sel < contacts.length;
  $("#nav-contacts").textContent = contacts.length;
}

function reportAdded(r) {
  let msg = `Added ${plural(r.added, "contact")}.`;
  if (r.duplicates) msg += ` ${r.duplicates} already in your list.`;
  if (r.invalid && r.invalid.length) msg += ` Skipped ${r.invalid.length} invalid: ${r.invalid.slice(0, 5).join(", ")}${r.invalid.length > 5 ? "…" : ""}`;
  toast(msg, r.invalid && r.invalid.length ? "warn" : "ok");
}

const importFile = guard(async (file) => {
  if (!file) return;
  const zone = $("#dropzone");
  zone.classList.add("busy");
  try {
    const form = new FormData();
    form.append("file", file);
    reportAdded(await api("/api/contacts/import", { method: "POST", form }));
    await loadContacts();
  } finally {
    zone.classList.remove("busy");
    $("#import-file").value = "";
  }
});

$("#import-file").addEventListener("change", () => importFile($("#import-file").files[0]));
const zone = $("#dropzone");
["dragenter", "dragover"].forEach((ev) => zone.addEventListener(ev, (e) => { e.preventDefault(); zone.classList.add("over"); }));
["dragleave", "drop"].forEach((ev) => zone.addEventListener(ev, () => zone.classList.remove("over")));
zone.addEventListener("drop", (e) => { e.preventDefault(); importFile(e.dataTransfer.files[0]); });

$("#manual-add").addEventListener("click", guard(async () => {
  const text = $("#manual-text").value;
  if (!text.trim()) return toast("Type or paste at least one email address.", "warn");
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
let design = { accent: "#4f46e5", blocks: [] };
const BLOCKS = {
  heading: { title: "Heading", icon: "heading" },
  text: { title: "Text", icon: "text" },
  image: { title: "Image", icon: "image" },
  button: { title: "Button", icon: "button" },
  divider: { title: "Divider", icon: "minus" },
};
const NEW_BLOCK = {
  heading: () => ({ type: "heading", text: "", align: "left" }),
  text: () => ({ type: "text", text: "", align: "left" }),
  image: () => ({ type: "image", src: "", alt: "", link: "", width: 100, align: "center" }),
  button: () => ({ type: "button", text: "Learn more", url: "", color: design.accent || "#4f46e5", align: "left" }),
  divider: () => ({ type: "divider" }),
};

const saveDraft = debounce(guard(async () => {
  await api("/api/draft", { method: "POST", json: { subject: $("#subject").value, design } });
  $("#save-state").textContent = "Saved";
}), 600);

function changed() {
  $("#save-state").textContent = "Saving…";
  saveDraft();
  renderPreviewSoon();
}

function field(label, input) {
  return el("label", { className: "field" }, label, input);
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
    body.push(field("Heading text", textInput(block, "text", { placeholder: "e.g. Big news, {{name}}!" })), alignSelect(block));
  } else if (block.type === "text") {
    body.push(field("Message", textInput(block, "text", { multiline: true, placeholder: "Your message… use **bold** or *italic*" })), alignSelect(block));
  } else if (block.type === "button") {
    const color = el("input", { type: "color" });
    color.value = block.color || "#4f46e5";
    color.addEventListener("input", () => { block.color = color.value; changed(); });
    body.push(
      el("div", { className: "grid2 tight" },
        field("Button text", textInput(block, "text")),
        field("Opens this link", textInput(block, "url", { placeholder: "https://yourshop.com/sale" }))),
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
      el("div", { className: "image-row" }, thumb, field("Upload image (PNG, JPG, GIF, max 5 MB)", file)),
      el("div", { className: "grid2 tight" },
        field("Link when clicked (optional)", textInput(block, "link", { placeholder: "https://…" })),
        field("Short description", textInput(block, "alt", { placeholder: "e.g. New spring collection" }))),
      el("div", { className: "grid2 tight" }, field("Size", width), alignSelect(block)),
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
    const meta = BLOCKS[block.type] || { title: block.type, icon: "text" };
    node.querySelector(".block-title b").textContent = meta.title;
    node.querySelector(".block-title use").setAttribute("href", `#i-${meta.icon}`);
    node.querySelector(".block-body").append(...blockBody(block));
    node.querySelector('[data-act="up"]').disabled = i === 0;
    node.querySelector('[data-act="down"]').disabled = i === design.blocks.length - 1;
    node.querySelector(".block-head").addEventListener("click", (e) => {
      const act = e.target.closest("[data-act]")?.dataset.act;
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

$$("[data-add]").forEach((b) =>
  b.addEventListener("click", () => {
    design.blocks.push(NEW_BLOCK[b.dataset.add]());
    renderBlocks();
    changed();
    const last = $("#blocks").lastElementChild;
    last?.scrollIntoView({ behavior: "smooth", block: "center" });
    last?.querySelector("input, textarea")?.focus({ preventScroll: true });
  }));
$("#subject").addEventListener("input", changed);

$("#insert-name").addEventListener("click", () => {
  const s = $("#subject");
  const at = s.selectionStart ?? s.value.length;
  s.value = `${s.value.slice(0, at)}{{name}}${s.value.slice(s.selectionEnd ?? at)}`;
  s.focus();
  s.setSelectionRange(at + 8, at + 8);
  changed();
});

$$("#device-toggle button").forEach((b) => b.addEventListener("click", () => {
  $$("#device-toggle button").forEach((x) => x.classList.toggle("active", x === b));
  $("#live-preview").parentElement.classList.toggle("mobile", b.dataset.device === "mobile");
}));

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
  if (currentPage === "compose") await previewInto($("#live-preview"), "Jane");
});
const renderPreviewSoon = debounce(renderPreview, 400);

// ---------- send ----------
async function refreshSendTab() {
  const s = await refreshStatus();
  const cfg = s.smtp;
  const from = fromAddress();
  const n = selectedContacts().length;
  const subject = $("#subject").value;
  $("#sum-from").textContent = from ? `${cfg.from_name ? cfg.from_name + " " : ""}<${from}>` : "Not set up";
  $("#sum-subject").textContent = subject || "(no subject)";
  $("#sum-recipients").textContent = plural(n, "contact");
  $("#sum-quota").textContent = `${s.usage.left >= 1e9 ? "No limit" : s.usage.left + " emails can be sent now"} ` +
    `(max ${s.limits.per_hour || "∞"}/hour, ${s.limits.per_day || "∞"}/day)`;

  const checks = [
    [isConnected(), isConnected() ? `Sending from ${from}` : "Your email account isn't connected yet", "settings", "Connect"],
    [Boolean(subject.trim()), subject.trim() ? "Subject line added" : "Your email needs a subject", "compose", "Add"],
    [hasContent(), hasContent() ? "Email has content" : "Your email is empty", "compose", "Write"],
    [n > 0, n ? `${plural(n, "contact")} will receive it` : "No contacts selected", "contacts", "Add"],
  ];
  if (n > s.usage.left) {
    checks.push([false, `Only ${s.usage.left} can go out now because of your sending limits. The rest will wait and you can resume later.`]);
  }
  $("#send-checks").replaceChildren(...checks.map(([ok, text, page, action]) => el("li", { className: ok ? "" : "bad" },
    icon(ok ? "check" : "alert"), el("span", {}, text),
    !ok && page ? el("button", { className: "btn", "data-goto": page }, action) : "")));

  $("#send-all-label").textContent = n ? `Send to ${plural(n, "contact")}` : "Send";
  if (!$("#test-to").value) $("#test-to").value = from || "";
  $("#preview-from").textContent = cfg.from_name || from || "Your business";
  $("#preview-avatar").textContent = (cfg.from_name || from || "?")[0];
  await Promise.all([updateSendPreview(), loadCampaigns(), pollJob()]);
}

async function updateSendPreview() {
  const r = await previewInto($("#send-preview"), $("#preview-name").value);
  $("#preview-subject").textContent = r.subject || "(no subject)";
}

$("#preview-name").addEventListener("input", debounce(guard(updateSendPreview), 300));

$("#send-test").addEventListener("click", guard(async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  btn.textContent = "Sending…";
  try {
    const r = await api("/api/send-test", { method: "POST", json: { to: $("#test-to").value, subject: $("#subject").value, design } });
    toast(`${r.message} Check your inbox (and spam folder).`);
  } finally {
    btn.disabled = false;
    btn.textContent = "Send test";
  }
}));

$("#send-all").addEventListener("click", guard(async () => {
  const list = selectedContacts();
  if (!list.length) return toast("No contacts selected.", "error");
  if (!confirm(`Send "${$("#subject").value}" to ${plural(list.length, "contact")}?`)) return;
  await api("/api/send", { method: "POST", json: { subject: $("#subject").value, design, contact_ids: list.map((c) => c.id) } });
  toast("Sending started. You can keep working; we'll keep going in the background.");
  guard(pollJob)();
}));

$("#stop-send").addEventListener("click", guard(async () => {
  await api("/api/job/stop", { method: "POST" });
  await pollJob();
}));

// The server sends in short steps (a few emails each), so this page drives the job:
// while a send is running it keeps asking for the next step. Leaving the page pauses
// sending; it continues automatically next time Review & send is opened.
let pollTimer;
let stepping = false;
async function pollJob() {
  clearTimeout(pollTimer);
  let { job } = await api("/api/job");
  if (job?.state === "running" && !stepping) {
    stepping = true;
    try {
      showJob(job);
      const r = await api(`/api/campaigns/${job.campaign_id}/step`, { method: "POST" });
      job = r.job;
      if (job.state === "running") pollTimer = setTimeout(guard(pollJob), Math.max(300, r.wait_ms || 0));
    } catch (e) {
      pollTimer = setTimeout(guard(pollJob), 5000);  // network hiccup: try again shortly
      throw e;
    } finally {
      stepping = false;
    }
  }
  showJob(job);
  if (job && job.state !== "running") loadCampaigns();
}

function showJob(job) {
  const card = $("#progress-card");
  if (!job) { card.hidden = true; return; }
  card.hidden = false;
  const done = job.sent + job.failed;
  $("#progress-bar").style.width = `${job.total ? Math.round((100 * done) / job.total) : 100}%`;
  $("#progress-bar").className = job.state === "error" ? "error" : job.state === "running" ? "" : "done";
  $("#progress-text").textContent = job.state === "running" ? `${job.message} · keep this page open while sending` : job.message;
  $("#stop-send").hidden = job.state !== "running";
  $("#send-all").disabled = job.state === "running";
}

async function loadCampaigns() {
  campaigns = (await api("/api/campaigns")).campaigns;
  const rows = $("#campaign-rows");
  rows.replaceChildren();
  for (const c of campaigns) {
    const actions = el("td", { className: "row nowrap" });
    if (c.pending) {
      actions.append(el("button", { className: "btn sm", onclick: guard(async () => {
        await api(`/api/campaigns/${c.id}/resume`, { method: "POST", json: {} });
        toast("Resumed sending.");
        guard(pollJob)();
      }) }, "Resume"));
    }
    if (c.failed) {
      actions.append(el("button", { className: "btn sm", onclick: guard(async () => {
        const { failed } = await api(`/api/campaigns/${c.id}/failed`);
        alert(failed.map((f) => `${f.email}: ${f.error}`).join("\n"));
      }) }, "Why failed?"));
      actions.append(el("button", { className: "btn sm", onclick: guard(async () => {
        await api(`/api/campaigns/${c.id}/resume`, { method: "POST", json: { retry_failed: true } });
        toast("Retrying failed emails.");
        guard(pollJob)();
      }) }, "Retry"));
    }
    rows.append(el("tr", {},
      el("td", { className: "muted" }, c.created.slice(0, 16)), el("td", {}, c.subject),
      el("td", {}, el("span", { className: "pill ok" }, String(c.sent || 0))),
      el("td", {}, el("span", { className: c.failed ? "pill bad" : "pill" }, String(c.failed || 0))),
      el("td", {}, el("span", { className: c.pending ? "pill wait" : "pill" }, String(c.pending || 0))), actions));
  }
  if (!campaigns.length) rows.append(el("tr", {}, el("td", { colspan: "6", className: "empty" }, "Nothing sent yet.")));
}

// ---------- settings: sub-tabs ----------
$$("#settings-tabs button").forEach((b) => b.addEventListener("click", () => {
  $$("#settings-tabs button").forEach((x) => x.classList.toggle("active", x === b));
  $$(".stab").forEach((s) => (s.hidden = s.id !== `stab-${b.dataset.stab}`));
}));

// ---------- settings: connect wizard ----------
const LOGOS = {
  gmail: { text: "G", bg: "#ea4335", sub: "gmail.com & Workspace" },
  outlook: { text: "O", bg: "#0078d4", sub: "Outlook, Hotmail, 365" },
  zoho: { text: "Z", bg: "#e42527", sub: "Zoho Mail" },
  yahoo: { text: "Y", bg: "#6001d2", sub: "Yahoo Mail" },
  custom: { icon: "server", bg: "#475569", sub: "cPanel, hosting, other" },
};
const SHORT_NAMES = { gmail: "Gmail", outlook: "Outlook", zoho: "Zoho", yahoo: "Yahoo", custom: "email" };
let presets = {};
let preset = "gmail";
let autoHost = "";

function logo(key) {
  const l = LOGOS[key] || LOGOS.custom;
  const node = el("span", { className: "provider-logo" }, l.icon ? icon(l.icon) : l.text);
  node.style.background = l.bg;
  return node;
}

function wizardStep(n) {
  [1, 2, 3].forEach((i) => ($(`#w${i}`).hidden = i !== n));
  $$(".wsteps li").forEach((li) => {
    const i = Number(li.dataset.w);
    li.classList.toggle("active", i === n);
    li.classList.toggle("done", i < n);
  });
}

function showWizard(on) {
  $("#wizard").hidden = !on;
  $("#conn-card").hidden = on;
}

async function loadSettings() {
  const s = await refreshStatus();
  presets = s.presets;
  const order = Object.keys(LOGOS).filter((k) => presets[k]).concat(Object.keys(presets).filter((k) => !LOGOS[k]));
  $("#providers").replaceChildren(...order.map((k) => [k, presets[k]]).map(([k, p]) =>
    el("button", { type: "button", className: "provider", onclick: () => pickProvider(k, false) },
      logo(k), el("span", {}, (p.label.split(" (")[0]), el("small", {}, LOGOS[k]?.sub || "")))));
  renderConnected();
  $("#lim-hour").value = s.limits.per_hour;
  $("#lim-day").value = s.limits.per_day;
  $("#lim-delay").value = s.limits.delay_seconds;
  $("#usage").textContent = `Sent in the last hour: ${s.usage.last_hour} · last 24 hours: ${s.usage.last_day}. Set 0 for no limit.`;
  $("#footer-text").value = s.footer;
}

function renderConnected() {
  const cfg = settings.smtp;
  if (!isConnected()) {
    showWizard(true);
    if ($("#w3").hidden) wizardStep(1);
    return;
  }
  if (!$("#w3").hidden && !$("#wizard").hidden) return;  // keep the success screen until the user moves on
  showWizard(false);
  const key = cfg.preset || "custom";
  $("#cc-logo").replaceWith(Object.assign(logo(key), { id: "cc-logo" }));
  $("#cc-email").textContent = fromAddress();
  const sec = { ssl: "SSL/TLS", starttls: "STARTTLS", none: "no encryption" }[cfg.security] || cfg.security;
  $("#cc-server").textContent = `${presets[key]?.label.split(" (")[0] || "Custom"} · ${cfg.host}:${cfg.port} · ${sec}`;
}

function pickProvider(key, keepValues) {
  preset = key;
  const p = presets[key];
  const cfg = settings.smtp;
  const editingSaved = cfg.host && cfg.preset === key;
  $("#w-title").textContent = key === "custom" ? "Connect your email" : `Connect your ${SHORT_NAMES[key]}`;
  $("#w-pass-label").textContent = p.password_label || "Password";
  $("#w-steps").replaceChildren(...(p.steps || []).map((t) => el("li", {}, t)));
  $("#w-help").hidden = !p.help_url;
  if (p.help_url) {
    $("#w-help").href = p.help_url;
    $("#w-help span").textContent = key === "gmail" || key === "yahoo" ? "Create an app password" : "Open help page";
  }
  $("#preset-hint").textContent = p.hint || "";
  $("#w-error").hidden = true;

  if (!keepValues) {
    const src = editingSaved ? cfg : {};
    const email = src.username || src.from_email || "";
    $("#smtp-email").value = email;
    $("#smtp-from-name").value = src.from_name || cfg.from_name || "";
    $("#smtp-username").value = src.username && src.username !== email ? src.username : "";
    $("#smtp-from-email").value = src.from_email && src.from_email !== email ? src.from_email : "";
    $("#smtp-reply-to").value = src.reply_to || "";
    $("#smtp-password").value = "";
    $("#smtp-password").placeholder = editingSaved && cfg.has_password ? "•••••••• saved – leave blank to keep" : "";
  }
  $("#smtp-host").value = editingSaved && !keepValues ? cfg.host : p.host;
  $("#smtp-port").value = editingSaved && !keepValues ? cfg.port : p.port;
  $("#smtp-security").value = editingSaved && !keepValues ? cfg.security : p.security;
  autoHost = "";
  if (key === "custom") guessHost();
  $("#advanced").open = key === "custom" && !$("#smtp-email").value;
  wizardStep(2);
  ($("#smtp-from-name").value ? $("#smtp-email") : $("#smtp-from-name")).focus();
}

function emailDomain() {
  const v = $("#smtp-email").value.trim().toLowerCase();
  return v.includes("@") ? v.split("@").pop() : "";
}

function guessHost() {
  const d = emailDomain();
  const host = $("#smtp-host");
  if (preset !== "custom" || !d.includes(".")) return;
  if (!host.value || host.value === autoHost) {
    autoHost = `mail.${d}`;
    host.value = autoHost;
  }
}

$("#smtp-email").addEventListener("input", guessHost);
$("#smtp-email").addEventListener("change", () => {
  // Typed a Gmail/Outlook/... address under another provider? Switch to the matching settings.
  const d = emailDomain();
  const match = Object.entries(presets).find(([, p]) => (p.domains || []).includes(d));
  if (match && match[0] !== preset) {
    pickProvider(match[0], true);
    toast(`That's a ${SHORT_NAMES[match[0]]} address, so we switched to ${SHORT_NAMES[match[0]]} settings.`, "warn");
  }
});

$("#pw-toggle").addEventListener("click", () => {
  const pw = $("#smtp-password");
  pw.type = pw.type === "password" ? "text" : "password";
});
$("#w-back").addEventListener("click", () => wizardStep(1));

function smtpFormData() {
  const email = $("#smtp-email").value.trim();
  return {
    preset,
    host: $("#smtp-host").value,
    port: $("#smtp-port").value,
    security: $("#smtp-security").value,
    username: $("#smtp-username").value.trim() || email,
    from_email: $("#smtp-from-email").value.trim(),
    from_name: $("#smtp-from-name").value,
    reply_to: $("#smtp-reply-to").value,
    password: $("#smtp-password").value,
  };
}

$("#w2").addEventListener("submit", guard(async (e) => {
  e.preventDefault();
  const btn = $("#w-connect");
  const previousPreset = settings.smtp.preset;
  if (!$("#smtp-password").value && !(settings.smtp.has_password && settings.smtp.preset === preset)) {
    $("#w-error").textContent = "Please enter your password.";
    $("#w-error").hidden = false;
    return $("#smtp-password").focus();
  }
  btn.disabled = true;
  btn.textContent = "Connecting… this can take a few seconds";
  $("#w-error").hidden = true;
  try {
    await api("/api/smtp/connect", { method: "POST", json: smtpFormData() });
  } catch (err) {
    $("#w-error").textContent = err.message;
    $("#w-error").hidden = false;
    return;
  } finally {
    btn.disabled = false;
    btn.textContent = "Connect & test";
  }
  let text = "Your email account is ready to send.";
  if (previousPreset !== preset) {
    const p = presets[preset];
    await api("/api/settings", { method: "POST", json: { limits: {
      per_hour: p.per_hour, per_day: p.per_day, delay_seconds: settings.limits.delay_seconds } } });
    text += ` We set safe sending limits for you (${p.per_hour}/hour, ${p.per_day}/day). You can change them in Sending limits.`;
  }
  $("#w3-text").textContent = text;
  wizardStep(3);
  await loadSettings();
}));

$("#cc-test").addEventListener("click", guard(async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  btn.textContent = "Testing…";
  try {
    toast((await api("/api/smtp/test", { method: "POST", json: {} })).message);
  } finally {
    btn.disabled = false;
    btn.textContent = "Test connection";
  }
}));

$("#cc-change").addEventListener("click", () => {
  showWizard(true);
  pickProvider(settings.smtp.preset && presets[settings.smtp.preset] ? settings.smtp.preset : "custom", false);
});

$("#cc-disconnect").addEventListener("click", guard(async () => {
  if (!confirm("Disconnect this email account? Your contacts and emails are kept.")) return;
  await api("/api/smtp/disconnect", { method: "POST" });
  toast("Email account disconnected.");
  wizardStep(1);
  await loadSettings();
}));

// ---------- settings: limits & footer ----------
$("#stab-limits").addEventListener("submit", guard(async (e) => {
  e.preventDefault();
  await api("/api/settings", { method: "POST", json: { limits: {
    per_hour: $("#lim-hour").value, per_day: $("#lim-day").value, delay_seconds: $("#lim-delay").value } } });
  toast("Limits saved.");
  await loadSettings();
}));

$("#stab-footer").addEventListener("submit", guard(async (e) => {
  e.preventDefault();
  await api("/api/settings", { method: "POST", json: { footer: $("#footer-text").value } });
  toast("Footer saved.");
}));

// ---------- start ----------
guard(async () => {
  const session = await api("/api/session");
  CSRF = session.csrf;
  $("#logout").hidden = !session.login;
  await Promise.all([loadContacts(), loadDraft(), refreshStatus()]);
  const wanted = location.hash.slice(1);
  if (!isConnected() && !wanted) {
    go("settings");
    toast("Welcome! Start by connecting your business email account.", "warn");
  } else {
    go(wanted || "home");
  }
})();
