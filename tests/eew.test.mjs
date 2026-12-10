import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { createRequire } from "node:module";
import ts from "typescript";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { formatAppDate } from "./helpers/date-time.mjs";

const require = createRequire(import.meta.url);
const source = fs.readFileSync(new URL("../src/app/components/eew-view.tsx", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
const exports = {};
vm.runInNewContext(compiled, {
  exports,
  require: (name) => name === "@/lib/date-time" ? { formatAppDate } : name === "next/link" ? ({ href, children, ...props }) => React.createElement("a", { href, ...props }, children) : require(name),
  Intl, Date, AbortController,
});
const { fetchEewMessages, formatEewDate, eewCardClass, eewAccentClass, eewCardText, EewStatus, EewCard, EewDetail } = exports;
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
  assert.equal(formatEewDate("2026-01-02T03:04:05+09:00"), "2026/01/02 03:04:05");
  assert.equal(formatEewDate("2026-01-01T15:00:00Z"), "2026/01/02 00:00:00");
  assert.equal(formatEewDate(null), "不明");
  assert.equal(formatEewDate("bad-date"), "不明");
});

test("Forecast/warning/final/cancel colors; training/assumption override alert colors", () => {
  assert(eewCardClass(message).includes("amber"));
  assert(eewCardClass({ ...message, is_warning: true }).includes("red"));
  assert(eewCardClass({ ...message, is_final: true }).includes("amber"));
  assert(eewCardClass({ ...message, is_warning: true, is_final: true }).includes("red"));
  assert.equal(eewAccentClass(message), eewAccentClass({ ...message, is_final: true }));
  assert.equal(eewAccentClass({ ...message, is_warning: true }), eewAccentClass({ ...message, is_warning: true, is_final: true }));
  assert.equal(eewAccentClass({ ...message, is_cancelled: true }), "bg-gray-400");
  assert(eewCardClass({ ...message, is_warning: true, is_cancelled: true }).includes("gray"));
  for (const flag of ["is_training", "is_assumption"]) {
    const item = { ...message, is_warning: true, is_final: true, [flag]: true };
    assert(!/red|amber/.test(eewCardClass(item)));
    assert(!/red|amber/.test(eewAccentClass(item)));
    const html = renderToStaticMarkup(React.createElement(EewCard, { message: item }));
    assert(html.includes(flag === "is_training" ? "訓練" : "想定"));
  }
  const labels = renderToStaticMarkup(React.createElement(EewStatus, { message: { ...message, is_warning: true, is_final: true, is_cancelled: true } }));
  for (const value of ["第1報", "キャンセル"]) assert(labels.includes(value));
  assert(labels.indexOf("キャンセル") < labels.indexOf("第1報"));
  for (const value of ["警報", "予報", "最終報"]) assert(!labels.includes(value));
});

test("Card links to EEW detail; detail preserves full escaped body and null vs zero", () => {
  const card = renderToStaticMarkup(React.createElement(EewCard, { message }));
  assert(card.includes(`href="/eew/${id}"`));
  assert(card.includes("2026/10/16 12:40:02"));
  assert(card.includes("<h2"));
  assert(card.includes("-translate-x-[5px]"));
  assert(card.includes("absolute inset-0"));
  assert(card.includes("bg-white"));
  assert(!card.includes("border-l"));
  assert.equal((card.match(/【緊急地震速報/g) ?? []).length, 1);
  const detail = renderToStaticMarkup(React.createElement(EewDetail, { message: { ...message, latitude: 0, depth_km: null, origin_at: null, serial: null } }));
  assert(detail.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert(!detail.includes("<script>"));
  assert(detail.includes('>0</dd>'));
  assert(detail.includes("不明"));
  assert(!detail.includes("line-clamp"));
  for (const label of ["発表日時", "発生日時", "イベントID", "報数", "震源地", "緯度", "経度", "マグニチュード", "震源の深さ", "最大予測震度", "情報取得元", "警報", "最終報", "キャンセル", "訓練", "想定"]) assert(detail.includes(label), label);
});

test("Card summary excludes the title and contains up to two sentences with ellipsis only if needed", () => {
  const body = "タイトル\r\n12時頃、地震がありました。\n規模はM6.2程度です。\n注意文です。";
  const result = eewCardText(body);
  assert.equal(result.title, "タイトル");
  assert.equal(result.preview, "12時頃、地震がありました。\n規模はM6.2程度です。…");
  assert.equal(eewCardText("タイトル\n本文だけ").preview, "本文だけ");
  assert.equal(eewCardText("タイトル\n一文。二文。").preview, "一文。二文。");
  assert.equal(eewCardText("タイトル").preview, "");
  assert.equal(eewCardText("タイトル\nM6.2 occurred. Second sentence. More.").preview, "M6.2 occurred. Second sentence.…");
  const html = renderToStaticMarkup(React.createElement(EewCard, { message: { ...message, body } }));
  assert(html.indexOf("<h2") < html.indexOf("<time"));
  assert(html.indexOf("<time") < html.indexOf("12時頃"));
  assert(html.indexOf("規模はM6.2") < html.indexOf(">予報<"));
  assert(html.indexOf(">予報<") < html.indexOf("詳細を見る"));
  assert(!html.includes("注意文です"));
});

test("Detail reuses the layered message card and places unboxed fields after its divider", () => {
  const item = { ...message, body: "タイトル\n一文。二文。三文。", is_warning: true, is_final: true };
  const detail = renderToStaticMarkup(React.createElement(EewDetail, { message: item }));
  const [card, fields] = detail.split('<section aria-label="電文の詳細"');
  assert(card.includes("-translate-x-[5px]"));
  assert(card.includes("absolute inset-0"));
  assert(card.includes("bg-red-500"));
  assert(card.includes("bg-white"));
  assert(card.includes("<h2"));
  assert.equal((card.match(/タイトル/g) ?? []).length, 1);
  assert(card.includes("一文。二文。三文。"));
  assert(!card.includes("詳細を見る"));
  assert(card.includes(">最終報<"));
  assert(fields.includes("border-t"));
  assert(fields.includes("<dl"));
  assert(fields.includes("イベントID"));
  assert(!fields.includes("rounded-2xl"));
  assert(!fields.includes("bg-white"));
  const forecastFinal = renderToStaticMarkup(React.createElement(EewDetail, { message: { ...item, is_warning: false } }));
  assert(forecastFinal.includes("bg-amber-400"));
});

test("EEW is mounted behind shared login guard; navigation covers desktop and Drawer", () => {
  const app = fs.readFileSync(new URL("../src/app/components/shareboard-app.tsx", import.meta.url), "utf8");
  assert(app.indexOf('if (!currentUser) return <AuthScreen') < app.indexOf('<EewView '));
  assert(app.includes('key={`${currentUser.id}:${eewId ?? "list"}`}'));
  const shell = fs.readFileSync(new URL("../src/app/components/app-shell.tsx", import.meta.url), "utf8");
  assert(shell.includes('href: "/eew", label: "地震情報"'));
  assert.equal((shell.match(/<Navigation user=/g) ?? []).length, 2);
  assert(app.includes('page !== "search" && page !== "eew" && page !== "eew-detail"'));
  assert(!source.includes("SUPABASE_SECRET_KEY"));
  assert(!source.includes("setInterval"));
  assert(!source.includes(".channel("));
});

test("List and detail show the requested unofficial-source notice without changing its wording", () => {
  const paragraphs = [
    "このページでは、気象庁の発表情報をもとに提供されている非公式の外部サービスから取得した、地震情報や緊急地震速報などを表示しています。",
    "本ページは、気象庁やその他の公的機関とは関係のない非公式の情報提供機能です。",
    "通信状況や取得元サービス、システムの状態などにより、情報の遅延・欠落・誤りが生じる可能性があり、正確性・完全性・即時性を保証するものではありません。",
    "掲載内容は参考情報として提供するものであり、本ページの表示だけで判断せず、気象庁や自治体などの公的機関が発表する公式情報を確認してください。",
    "データ取得元：Wolfx Project",
  ];
  for (const messageId of [undefined, id]) {
    const html = renderToStaticMarkup(React.createElement(exports.default, { client: {}, messageId }));
    let previous = -1;
    for (const text of paragraphs) {
      const index = html.indexOf("<p>" + text + "</p>");
      assert(index > previous, text);
      previous = index;
    }
    assert(!html.includes("保存された緊急地震速報の電文を表示しています。"));
  }
});
