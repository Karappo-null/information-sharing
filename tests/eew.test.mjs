import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { createRequire } from "node:module";
import ts from "typescript";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const require = createRequire(import.meta.url);
const source = fs.readFileSync(new URL("../src/app/components/eew-view.tsx", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
const exports = {};
vm.runInNewContext(compiled, {
  exports,
  require: (name) => name === "next/link" ? ({ href, children, ...props }) => React.createElement("a", { href, ...props }, children) : require(name),
  Intl, Date, AbortController,
});
const { fetchEewMessages, formatEewDate, eewCardClass, EewStatus, EewCard, EewDetail } = exports;
const id = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const message = {
  id, source: "wolfx", event_id: "20261016123810", serial: 1,
  body: "【緊急地震速報（予報）第1報】\n本文\n<script>alert(1)</script>",
  origin_at: "2026-10-16T12:37:38+09:00", announced_at: "2026-10-16T03:40:02Z",
  hypocenter: "択捉島付近", latitude: 44.6, longitude: 147.6, magnitude: "6.2", depth_km: 10, max_intensity: "3",
  is_warning: false, is_final: false, is_cancelled: false, is_training: false, is_assumption: false,
  created_at: "2026-10-16T03:40:03Z",
};

function mockClient(result) {
  const calls = [];
  const query = {
    select(value) { calls.push(["select", value]); return this; },
    eq(...args) { calls.push(["eq", ...args]); return this; },
    order(...args) { calls.push(["order", ...args]); return this; },
    abortSignal(signal) { calls.push(["signal", signal]); return this; },
    then(resolve, reject) { return Promise.resolve(result).then(resolve, reject); },
  };
  return { calls, client: { from(table) { calls.push(["from", table]); return query; } } };
}

test("EEW list reads only eew_messages with two descending date sort keys", async () => {
  const { client, calls } = mockClient({ data: [message], error: null });
  const signal = new AbortController().signal;
  const result = await fetchEewMessages(client, undefined, signal);
  assert.equal(result[0].id, id);
  assert.equal(calls[0][1], "eew_messages");
  assert.equal(calls.filter(([op]) => op === "order").map(([, column]) => column).join(","), "announced_at,created_at");
  for (const [, , options] of calls.filter(([op]) => op === "order")) assert.equal(options.ascending, false);
  assert(calls.some(([op, value]) => op === "signal" && value === signal));
  assert(!calls.some(([op]) => op === "eq"));
});

test("EEW detail reads one UUID target; invalid IDs and missing records are empty", async () => {
  const { client, calls } = mockClient({ data: [message], error: null });
  await fetchEewMessages(client, id);
  assert.equal(JSON.stringify(calls.find(([op]) => op === "eq")), JSON.stringify(["eq", "id", id]));
  assert(!calls.some(([op]) => op === "order"));
  const invalid = mockClient({ data: [], error: null });
  assert.equal((await fetchEewMessages(invalid.client, "not-a-uuid")).length, 0);
  assert.equal(invalid.calls.length, 0);
  const empty = mockClient({ data: [], error: null });
  assert.equal((await fetchEewMessages(empty.client, id)).length, 0);
});

test("Fetch errors are not confused with an empty list", async () => {
  const { client } = mockClient({ data: null, error: { code: "42501", message: "denied" } });
  await assert.rejects(fetchEewMessages(client), (error) => error.code === "42501");
});

test("Dates always include year/seconds and are formatted in Japan time", () => {
  assert.equal(formatEewDate(message.announced_at), "2026/10/16 12:40:02");
  assert.equal(formatEewDate(null), "不明");
  assert.equal(formatEewDate("bad-date"), "不明");
});

test("Forecast/warning/final/cancel colors; training/assumption override alert colors", () => {
  assert(eewCardClass(message).includes("amber"));
  assert(eewCardClass({ ...message, is_warning: true }).includes("red"));
  assert(eewCardClass({ ...message, is_final: true }).includes("red"));
  assert(eewCardClass({ ...message, is_warning: true, is_cancelled: true }).includes("gray"));
  for (const flag of ["is_training", "is_assumption"]) {
    const item = { ...message, is_warning: true, is_final: true, [flag]: true };
    assert(!/red|amber/.test(eewCardClass(item)));
    const html = renderToStaticMarkup(React.createElement(EewCard, { message: item }));
    assert(html.includes(flag === "is_training" ? "訓練" : "想定"));
  }
  const labels = renderToStaticMarkup(React.createElement(EewStatus, { message: { ...message, is_warning: true, is_final: true, is_cancelled: true } }));
  for (const value of ["警報", "第1報", "最終報", "キャンセル"]) assert(labels.includes(value));
});

test("Card links to EEW detail; detail preserves full escaped body and null vs zero", () => {
  const card = renderToStaticMarkup(React.createElement(EewCard, { message }));
  assert(card.includes(`href="/eew/${id}"`));
  assert(card.includes("2026/10/16 12:40:02"));
  assert(card.includes("line-clamp-4"));
  const detail = renderToStaticMarkup(React.createElement(EewDetail, { message: { ...message, latitude: 0, depth_km: null, origin_at: null, serial: null } }));
  assert(detail.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert(!detail.includes("<script>"));
  assert(detail.includes('>0</dd>'));
  assert(detail.includes("不明"));
  assert(!detail.includes("line-clamp"));
  for (const label of ["発表日時", "発生日時", "イベントID", "報数", "震源地", "緯度", "経度", "マグニチュード", "震源の深さ", "最大予測震度", "情報取得元", "警報", "最終報", "キャンセル", "訓練", "想定"]) assert(detail.includes(label), label);
});

test("EEW is mounted behind shared login guard; navigation covers desktop and Drawer", () => {
  const app = fs.readFileSync(new URL("../src/app/components/shareboard-app.tsx", import.meta.url), "utf8");
  assert(app.indexOf('if (!currentUser) return <AuthScreen') < app.indexOf('<EewView '));
  assert(app.includes('key={`${currentUser.id}:${eewId ?? "list"}`}'));
  assert.equal((app.match(/href="\/eew" label="地震情報"/g) ?? []).length, 2);
  assert(app.includes('page !== "search" && page !== "eew" && page !== "eew-detail"'));
  assert(!source.includes("SUPABASE_SECRET_KEY"));
  assert(!source.includes("setInterval"));
  assert(!source.includes(".channel("));
});
