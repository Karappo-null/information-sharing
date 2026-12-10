import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { createRequire } from "node:module";
import ts from "typescript";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const require = createRequire(import.meta.url);
const read = (path) => fs.readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r/g, "");
const source = read("../src/app/components/shareboard-app.tsx");
const ast = ts.createSourceFile("app.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const functions = {};
function visit(node) {
  if (ts.isFunctionDeclaration(node) && node.name) functions[node.name.text] = node.getText(ast);
  ts.forEachChild(node, visit);
}
visit(ast);
function get(name, context) {
  const code = ts.transpileModule(functions[name], { compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React } }).outputText;
  return vm.runInNewContext(code + "\n" + name, context);
}
const post = { id: "post", helpfulCount: 5, conversationCount: 8, viewCount: 124, detailViewCount: 31 };

test("Impressions are visible to all roles, detail views remain member/admin only", () => {
  const context = { React, postLink: () => "/posts/post", Link: ({ children, ...props }) => React.createElement("a", props, children),
    ChartNoAxesColumn: () => React.createElement("svg", { "data-icon": "impression" }), Eye: () => React.createElement("svg", { "data-icon": "detail" }), MessageCircle: () => null, ThumbsUp: () => null };
  for (const name of ["HelpfulButton", "ConversationCount", "PostEngagement"]) context[name] = get(name, context);
  for (const role of ["user", "member", "admin"]) {
    const html = renderToStaticMarkup(React.createElement(context.PostEngagement, { post, controls: { user: { role }, busy: false } }));
    assert(html.includes("役に立った 5")); assert(html.includes("会話数 8"));
    assert(html.indexOf("役に立った") < html.indexOf("会話数"));
    assert(html.includes('aria-label="表示回数 124"'));
    assert.equal(html.includes('aria-label="詳細閲覧数 31"'), role !== "user");
    assert(html.includes('data-icon="impression"'));
    assert.equal(html.includes('data-icon="detail"'), role !== "user");
    assert(!html.includes("表示 124")); assert(!html.includes("詳細 31"));
    assert(!html.includes("<a"), "conversation count is not a navigation link");
    assert(html.includes("flex-wrap"));
  }
  assert(functions.SearchPosts.includes("<HomePostSummary"));
  assert(!functions.HelpfulButton.includes("mt-3"), "alignment does not depend on translating a metric");
  for (const name of ["HomePostSummary", "PostCard"]) assert(functions[name].includes("<PostEngagement"), name);
});

test("User requests impression totals only; member requests internal totals, both batched", async () => {
  for (const canModerate of [false, true]) {
    const calls = [];
    const attach = get("attachConversationCounts", { canModerate, setNotice: () => assert.fail("unexpected error"),
      supabase: { from: () => ({ select: () => ({ in: async () => ({ data: [], error: null }) }) }), rpc: async (name, args) => {
        calls.push(name); assert.equal(JSON.stringify(args.p_post_ids), '["one","two"]');
        if (name !== "get_conversation_counts") assert.equal(name, canModerate ? "get_post_internal_view_counts" : "get_post_view_counts");
        return { data: name === "get_conversation_counts" ? [{ post_id: "one", conversation_count: 8 }] : canModerate ? [{ post_id: "one", impression_count: 124, detail_view_count: 31 }] : [{ post_id: "one", view_count: 124 }], error: null };
      } } });
    const rows = await attach([{ id: "one" }, { id: "two" }]);
    assert.equal(rows[0].conversationCount, 8);
    assert.equal(rows[0].detailViewCount, canModerate ? 31 : undefined);
    assert.equal(rows[0].viewCount, 124);
    assert.equal(calls.length, 2);
    await attach([]); assert.equal(calls.length, 2);
  }
});

const formSource = read("../src/app/components/conversation-form.tsx");
const formCode = ts.transpileModule(formSource, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
function formHarness() {
  const slots = []; let index = 0;
  const exports = {};
  vm.runInNewContext(formCode, { exports, require: (name) => name === "react" ? {
    useState: (initial) => { const slot = index++; if (!(slot in slots)) slots[slot] = initial; return [slots[slot], (value) => { slots[slot] = value; }]; },
    useRef: (initial) => { const slot = index++; return slots[slot] ??= { current: initial }; },
  } : require(name) });
  return { render(props) { index = 0; return exports.default(props); } };
}
const textarea = (tree) => tree.props.children[0].props.children[1];
const buttons = (tree) => tree.props.children[2].props.children;
const event = () => ({ preventDefault() {}, currentTarget: {} });

test("Shared textarea keeps multiline text and has no Enter-submit shortcut", async () => {
  const form = formHarness(); let submits = 0;
  const props = { label: "本文", busy: false, submit: async () => { submits++; return true; } };
  let tree = form.render(props), input = textarea(tree);
  assert.equal(input.type, "textarea"); assert.equal(input.props.rows, 3);
  assert.equal(input.props.onKeyDown, undefined);
  input.props.onChange({ target: { value: "文化祭\n準備" } });
  tree = form.render(props); input = textarea(tree);
  assert.equal(input.props.value, "文化祭\n準備"); assert.equal(submits, 0);
  input.props.onCompositionStart(); await tree.props.onSubmit(event());
  assert.equal(submits, 0, "even a submit during composition is blocked");
  input.props.onCompositionEnd(); await tree.props.onSubmit(event());
  assert.equal(submits, 1); assert.equal(textarea(form.render(props)).props.value, "");
  assert(formSource.includes("focus:ring-2"));
});

test("Comment/Reply share cancel, loading and failed-submit retention; double submits locked", async () => {
  const form = formHarness(); let submits = 0, finish;
  const props = { initial: "保存する本文", label: "本文", busy: false, submit: () => { submits++; return new Promise((resolve) => { finish = resolve; }); } };
  const tree = form.render(props);
  const pending = tree.props.onSubmit(event());
  await tree.props.onSubmit(event()); assert.equal(submits, 1);
  assert(textarea(form.render(props)).props.disabled);
  finish(false); await pending;
  assert.equal(textarea(form.render(props)).props.value, "保存する本文");
  buttons(form.render(props))[1].props.onClick();
  assert.equal(textarea(form.render(props)).props.value, "");
  assert(functions.PostCard.includes("<CommentComposer"));
  assert(read("../src/app/components/comment-composer.tsx").includes('<ConversationForm label="コメントを書く"'));
  assert(read("../src/app/components/comment-replies.tsx").includes("return <ConversationForm initial={initial}"));
  assert(!functions.PostCard.includes('<input name="body"'));
  assert(functions.PostCard.includes('"border-[#e4ebe6] bg-white"'));
});

const sql = read("../supabase/migrations/20261020_post_metrics_and_conversation_ui.sql");
const schema = read("../supabase/schema.sql");
function definition(text, name) {
  text += "\n" + fs.readFileSync(new URL("../supabase/migrations/20261031_post_topics_phase2.sql", import.meta.url), "utf8").replace(/\r/g, "");
  const start = text.lastIndexOf(`create or replace function public.${name}(`);
  return text.slice(start, text.indexOf("$$;", start) + 3);
}
test("Detail totals remain member/admin only; public impression RPC returns no raw logs or detail totals", () => {
  const metrics = definition(sql, "get_post_internal_view_counts");
  assert(metrics.includes("auth.uid() is null or not public.can_moderate()"));
  assert(metrics.includes("security definer set search_path = public"));
  assert(metrics.includes("returns table(post_id uuid, impression_count bigint, detail_view_count bigint)"));
  assert(!metrics.includes("user_id")); assert(!metrics.includes("viewed_at"));
  assert(sql.includes("from public, anon, authenticated"));
  assert(sql.includes("to authenticated"));
  assert(!sql.includes("grant select")); assert(!sql.includes("create policy"));
  for (const name of ["get_post_internal_view_counts", "get_conversation_counts"]) assert.equal(definition(sql, name), definition(schema, name));
  const publicCounts = read("../supabase/migrations/20261021_public_post_impression_counts.sql");
  assert.equal(definition(publicCounts, "get_post_view_counts"), definition(schema, "get_post_view_counts"));
  assert(publicCounts.includes("auth.uid() is null"));
  assert(publicCounts.includes("p.hidden_at is null or public.can_moderate()"));
  assert(publicCounts.includes("p.deleted_at is null"));
  assert(publicCounts.includes("t.deleted_at is null and t.hidden_at is null"));
  assert(publicCounts.includes("returns table(post_id uuid, view_count bigint)"));
  assert(!publicCounts.includes("get_post_internal_view_counts("));
  assert(!publicCounts.includes("public.post_detail_views"));
  assert(!publicCounts.includes("grant select"));
});

test("Conversation totals exclude inactive parents and children for every role", () => {
  const count = definition(sql, "get_conversation_counts");
  const [comments, replies] = count.split("union all");
  assert(comments.includes("p.deleted_at is null and p.hidden_at is null"));
  assert(comments.includes("c.deleted_at is null and c.hidden_at is null"));
  assert(replies.includes("c.deleted_at is null and c.hidden_at is null and r.deleted_at is null and r.hidden_at is null"));
  assert(!count.includes("is_admin()")); assert(!count.includes("can_moderate()"));
});
