import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const source = fs.readFileSync(new URL("../src/app/components/admin-broadcasts.tsx", import.meta.url), "utf8");
const ast = ts.createSourceFile("broadcast.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const functions = new Map();
function visit(node) {
  if (ts.isFunctionDeclaration(node) && node.name) functions.set(node.name.text, node.getText(ast));
  ts.forEachChild(node, visit);
}
visit(ast);
function getFunction(name, context) {
  const code = ts.transpileModule(functions.get(name), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return vm.runInNewContext(code + String.fromCharCode(10) + name, context);
}

function sender(rpc, storageFailure = false) {
  const calls = [], stored = new Map();
  const context = {
    draft: { requestId: "10000000-0000-0000-0000-000000000099", title: "Title", body: "Body", attempted: false },
    busy: false, sending: { current: false }, storageKey: "draft",
    sessionStorage: {
      setItem(key, value) { if (storageFailure) throw new Error("storage unavailable"); stored.set(key, value); calls.push("persist"); },
    },
    client: { rpc: async (name, args) => { calls.push([name, args]); return rpc(args); } },
    setDraft(value) { context.draft = value; },
    setBusy(value) { context.busy = value; },
    setError(value) { context.error = value; },
    refresh: async () => calls.push("refresh"),
    loadHistory: async () => calls.push("history"),
  };
  return { context, calls, stored, send: getFunction("send", context) };
}

test("Rapid confirmation clicks send once and preserve request before dispatch", async () => {
  let resolve;
  const fixture = sender(() => new Promise((done) => { resolve = done; }));
  const first = fixture.send();
  await fixture.send();
  assert.equal(fixture.calls.filter(Array.isArray).length, 1);
  assert.equal(fixture.calls[0], "persist");
  resolve({ data: [{ id: "broadcast", sent_at: "2026-12-08T00:00:00Z", recipient_count: 4 }], error: null });
  await first;
  await fixture.send();
  assert.equal(fixture.calls.filter(Array.isArray).length, 1);
  assert.equal(fixture.context.draft.result.id, "broadcast");
  assert.equal(fixture.context.sending.current, false);
});

test("Uncertain failure retries the same immutable request and never clears its draft", async () => {
  let attempt = 0;
  const fixture = sender(async () => ++attempt === 1
    ? { error: { message: "network error" }, data: null }
    : { error: null, data: [{ id: "original", sent_at: "2026-12-08T00:00:00Z", recipient_count: 4 }] });
  await fixture.send();
  const pending = JSON.parse(fixture.stored.get("draft"));
  assert.equal(pending.attempted, true);
  assert.equal(fixture.context.draft.requestId, pending.requestId);
  await fixture.send();
  const requests = fixture.calls.filter(Array.isArray);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0][1], requests[1][1]);
  assert.equal(fixture.context.draft.result.id, "original");
});

test("Failed draft persistence prevents dispatch and releases the send lock", async () => {
  const fixture = sender(async () => { throw new Error("must not send"); }, true);
  await fixture.send();
  assert.equal(fixture.calls.filter(Array.isArray).length, 0);
  assert.equal(fixture.context.draft.attempted, false);
  assert.equal(fixture.context.sending.current, false);
  assert.equal(fixture.context.busy, false);
});
