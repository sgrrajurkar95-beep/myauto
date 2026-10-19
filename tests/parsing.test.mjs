import assert from "node:assert/strict";
import { test } from "node:test";

import ExcelJS from "exceljs";

import { parseFile, parseText } from "../lib/contacts.mjs";
import { render } from "../lib/email-builder.mjs";

test("parse pasted text in all supported formats", () => {
  const [found, invalid] = parseText(
    "a@x.com\nBob <B@X.com>\nc@x.com, Carol\nDave, d@x.com\nnot-an-email\na@x.com\ne@x.com; f@x.com",
  );
  assert.deepEqual(found, [["a@x.com", ""], ["b@x.com", "Bob"], ["c@x.com", "Carol"],
    ["d@x.com", "Dave"], ["e@x.com", ""], ["f@x.com", ""]]);
  assert.deepEqual(invalid, ["not-an-email"]);
});

test("parse CSV with header, semicolons and quotes", async () => {
  const csv = '﻿Name;E-mail Address;City\n"Doe, Jane";jane@x.com;Paris\nBad;nope;Rome\n';
  const [found, invalid] = await parseFile("list.csv", Buffer.from(csv));
  assert.deepEqual(found, [["jane@x.com", "Doe, Jane"]]);
  assert.deepEqual(invalid, ["nope"]);
});

test("parse CSV without header", async () => {
  const [found] = await parseFile("list.csv", Buffer.from("jane@x.com,Jane\r\njohn@x.com,John\r\n"));
  assert.deepEqual(found.map((c) => c[0]), ["jane@x.com", "john@x.com"]);
});

test("parse xlsx with first/last name and a hyperlinked email", async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Customers");
  ws.addRow(["First Name", "Last Name", "Email"]);
  ws.addRow(["Ann", "Lee", "ann@x.com"]);
  ws.addRow(["Bo", "", { text: "BO@x.com", hyperlink: "mailto:bo@x.com" }]);
  const [found] = await parseFile("c.xlsx", Buffer.from(await wb.xlsx.writeBuffer()));
  assert.deepEqual(found, [["ann@x.com", "Ann Lee"], ["bo@x.com", "Bo"]]);
});

test("unsupported file type is a friendly error", async () => {
  await assert.rejects(parseFile("c.pdf", Buffer.from("x")), /Unsupported file type/);
});

const DESIGN = { blocks: [
  { type: "heading", text: "Hi {{name}}" },
  { type: "text", text: "Big **sale** <script>alert(1)</script>" },
  { type: "button", text: "Shop", url: "https://shop.example.com" },
] };

test("render escapes and personalises", () => {
  const { html, text } = render(DESIGN, { name: "<Ann>" });
  assert.ok(!html.includes("<script>") && html.includes("&lt;script&gt;"));
  assert.ok(html.includes("Hi &lt;Ann&gt;"));
  assert.ok(html.includes("<strong>sale</strong>"));
  assert.ok(html.includes('href="https://shop.example.com"'));
  assert.ok(text.includes("HI <ANN>") && text.includes("Shop: https://shop.example.com"));
});

test("render rejects unsafe links", () => {
  const { html } = render({ blocks: [{ type: "button", text: "x", url: "javascript:alert(1)" }] });
  assert.ok(!html.includes("javascript:"));
});
