// Parsing customer email addresses from CSV, Excel, or pasted text.
import ExcelJS from "exceljs";

import { UserError } from "./errors.mjs";

const EMAIL_RE = /^[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
// "Jane Doe <jane@example.com>"
const ANGLE_RE = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/;
const NAME_HEADERS = ["name", "full name", "fullname", "first name", "firstname", "customer", "customer name"];
const LAST_HEADERS = ["last name", "lastname", "surname"];

export const isValidEmail = (email) => EMAIL_RE.test(email || "") && !email.includes("..");

const clean = (v) => (v === null || v === undefined ? "" : String(v).trim());

function add(contacts, invalid, email, name) {
  email = clean(email).replace(/^<+|>+$/g, "").toLowerCase();
  if (email.startsWith("mailto:")) email = email.slice(7);
  if (isValidEmail(email)) contacts.push([email, clean(name).slice(0, 200)]);
  else invalid.push(email);
}

function dedupe(contacts) {
  const seen = new Set();
  return contacts.filter(([email]) => !seen.has(email) && seen.add(email));
}

/**
 * Pasted text, one entry per line (or comma/semicolon separated):
 *   jane@example.com | jane@example.com, Jane Doe | Jane Doe, jane@example.com | Jane Doe <jane@example.com>
 * Returns [contacts, invalid] where contacts is a list of [email, name].
 */
export function parseText(text) {
  const contacts = [], invalid = [];
  for (let line of (text || "").split(/\r?\n/)) {
    line = line.trim();
    if (!line) continue;
    const m = line.match(ANGLE_RE);
    if (m) { add(contacts, invalid, m[2], m[1]); continue; }
    const parts = line.split(/[,;\t]/).map((p) => p.trim()).filter(Boolean);
    const emails = parts.filter((p) => p.includes("@"));
    const others = parts.filter((p) => !p.includes("@"));
    if (emails.length === 1 && others.length <= 1) add(contacts, invalid, emails[0], others[0] || "");
    else if (emails.length && !others.length) emails.forEach((e) => add(contacts, invalid, e, ""));
    else invalid.push(line);
  }
  return [dedupe(contacts), invalid];
}

/** Tabular rows (first row may be a header). Finds the email column by header, else by content. */
export function parseRows(rows) {
  rows = rows.map((r) => r.map(clean)).filter((r) => r.some(Boolean));
  if (!rows.length) return [[], []];

  const header = rows[0].map((h) => h.toLowerCase());
  let emailCol = header.findIndex((h) => h.includes("mail"));
  const nameCol = header.findIndex((h) => NAME_HEADERS.includes(h));
  const hasHeader = emailCol >= 0 || nameCol >= 0;
  const body = hasHeader ? rows.slice(1) : rows;

  if (emailCol < 0) {
    for (const row of body) {
      emailCol = row.findIndex(isValidEmail);
      if (emailCol >= 0) break;
    }
  }
  if (emailCol < 0) return [[], body.map((r) => r.join(" "))];

  // Combine "first name" + "last name" when there is no single name column.
  const lastCol = hasHeader ? header.findIndex((h) => LAST_HEADERS.includes(h)) : -1;

  const contacts = [], invalid = [];
  for (const row of body) {
    const email = row[emailCol] || "";
    let name = nameCol >= 0 ? row[nameCol] || "" : "";
    if (lastCol >= 0 && row[lastCol]) name = `${name} ${row[lastCol]}`.trim();
    if (email) add(contacts, invalid, email, name);
  }
  return [dedupe(contacts), invalid];
}

/** Minimal RFC 4180 CSV reader; the delimiter (, ; or tab) is guessed from the first line. */
export function parseCsv(text) {
  text = text.replace(/^﻿/, "");
  const nl = text.search(/\r?\n/);
  const firstLine = nl < 0 ? text : text.slice(0, nl);
  const delim = [",", ";", "\t"].map((d) => [d, firstLine.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === delim) { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += ch;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

function cellText(v) {
  if (v === null || v === undefined) return "";
  if (typeof v !== "object") return String(v);
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (v.richText) return v.richText.map((t) => t.text).join("");
  if ("text" in v) return cellText(v.text);       // hyperlinks, e.g. a mailto: link
  if ("result" in v) return cellText(v.result);   // formulas
  return "";
}

export async function parseFile(filename, data) {
  const name = (filename || "").toLowerCase();
  if (name.endsWith(".xlsx") || name.endsWith(".xlsm")) {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(data);
    const ws = wb.worksheets[0];  // first sheet only
    const rows = [];
    ws?.eachRow({ includeEmpty: false }, (r) => {
      const values = Array.isArray(r.values) ? r.values.slice(1) : [];
      rows.push(Array.from(values, cellText));
    });
    return parseRows(rows);
  }
  if (name.endsWith(".csv") || name.endsWith(".txt")) {
    return parseRows(parseCsv(Buffer.from(data).toString("utf8")));
  }
  throw new UserError("Unsupported file type. Please upload a .csv or .xlsx file.");
}
