import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { createRequire } from "node:module";
import ts from "typescript";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const require = createRequire(import.meta.url);
const source = fs.readFileSync(new URL("../src/app/components/comment-replies.tsx", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
function load(react = React) {
  const exports = {};
  vm.runInNewContext(compiled, {
    exports,
    require: (name) => name === "react" ? react : name === "./linked-text" ? ({ text }) => React.createElement("span", null, text)
      : name === "./conversation-form" ? () => null : name === "./content-actions-menu" ? ({ items }) => React.createElement("nav", null, items.map((item) => React.createElement("button", { key: item.label }, item.label))) : require(name),
  });
  return exports;
}
const api = load();
const reply = { id: "reply", comment_id: "comment", author_id: "author", body: "返信の本文", is_deleted: false, is_hidden: false, created_at: "2026-10-19", updated_at: null, profiles: { display_name: "投稿者" } };
const actions = { edit() {}, remove() {}, moderate() {}, copy() {} };
const labels = (role, own = false, changes = {}, inactive = false, parentHidden = false) => Array.from(api.replyActions({ ...reply, ...changes }, { id: own ? "author" : "other", role }, inactive, parentHidden, actions), (item) => item.label);

test("Reply menus grant ownership, moderation and admin powers separately", () => {
  assert.deepEqual(labels("user"), ["リンクをコピー"]);
  assert.deepEqual(labels("user", true), ["編集", "リンクをコピー", "削除"]);
  assert.deepEqual(labels("member"), ["リンクをコピー", "運営非表示にする"]);
  assert.deepEqual(labels("member", true), ["編集", "リンクをコピー", "運営非表示にする", "削除"]);
  assert.deepEqual(labels("admin"), ["編集", "リンクをコピー", "運営非表示にする", "削除"]);
  assert.deepEqual(labels("member", false, { is_hidden: true }), ["リンクをコピー", "運営非表示を解除"]);
  for (const role of ["user", "member", "admin"]) {
    assert.deepEqual(labels(role, true, { is_deleted: true }), ["リンクをコピー"]);
    assert.deepEqual(labels(role, true, {}, true), ["リンクをコピー"]);
  }
  assert(!labels("user", true, {}, false, true).includes("編集"));
});

function context(role = "user", changes = {}) {
  return { user: { id: "other", role }, postId: "post", replies: [], busy: false, parentInactive: false, mutate: async () => true, copy() {}, formatDate: () => "10/19 12:00", status: (deleted, hidden) => `${deleted ? "削除済み" : ""}${hidden ? "非表示" : ""}`, ...changes };
}
const card = (role, changes = {}) => renderToStaticMarkup(React.createElement(api.ReplyCard, { reply: { ...reply, ...changes }, context: context(role), parentInactive: false, parentHidden: false }));

test("Deleted Replies disappear for user/member; admin retains original with status", () => {
  assert.equal(card("user", { is_deleted: true }), "");
  assert.equal(card("member", { is_deleted: true }), "");
  const html = card("admin", { is_deleted: true });
  assert(html.includes("削除済み"));
  assert(html.includes(reply.body));
  assert(!html.includes(">削除</button>"));
});

test("Hidden Reply is a sanitized placeholder for user, inspectable by member/admin", () => {
  const user = card("user", { is_hidden: true });
  assert(user.includes("この返信は運営者により非表示"));
  assert(!user.includes(reply.body));
  assert(!user.includes("投稿者"));
  assert(!user.includes("<button"));
  for (const role of ["member", "admin"]) {
    const html = card(role, { is_hidden: true });
    assert(html.includes(reply.body));
    assert(html.includes("運営非表示を解除"));
  }
});

test("Reply has anchor and safe body renderer, but no nested Reply/Helpful/view controls", () => {
  const html = card("user");
  assert(html.includes('id="reply-reply"'));
  assert(html.includes(reply.body));
  assert(!html.includes("役に立った"));
  assert(!html.includes("表示回数"));
  assert(!html.includes(">返信</button>"));
  assert(source.includes("<LinkedText text={reply.body"));
  assert(source.includes("#reply-${id}"));
  assert(source.includes('window.addEventListener("hashchange", scroll)'));
});

test("Thread exists only in detail context; deleted parent removes tree, hidden parent keeps children", () => {
  assert.equal(renderToStaticMarkup(React.createElement(api.ReplyThread, { comment: { id: "comment" } })), "");
  for (const role of ["user", "member", "admin"]) {
    const ctx = context(role, { replies: [reply] });
    const local = load({ ...React, useContext: () => ctx });
    const html = renderToStaticMarkup(React.createElement(local.ReplyThread, { comment: { id: "comment", is_hidden: true } }));
    assert(html.includes(reply.body));
    assert(!html.includes("このコメントに返信"));
    if (role !== "admin") assert.equal(renderToStaticMarkup(React.createElement(local.ReplyThread, { comment: { id: "comment", is_deleted: true } })), "");
  }
});

test("Reply mutations use one action, batch reload, then refresh Post; failed action does not refresh", async () => {
  for (const fail of [false, true]) {
    const calls = [], states = [];
    const local = load({ ...React, useState: (initial) => [initial, (value) => states.push(value)], useEffect() {}, useRef: (initial) => ({ current: initial }), useCallback: (fn) => fn });
    const tree = local.ReplyProvider({
      client: { rpc: async (name) => { calls.push(name); return { data: [], error: fail && name === "create_reply" ? { message: "denied" } : null }; } },
      user: { id: "user", role: "user" }, postId: "post", parentInactive: false, ready: true,
      onChange: async () => calls.push("refresh"), formatDate() {}, status() {}, children: null,
    });
    assert.equal(await tree.props.value.mutate("create_reply", { p_comment_id: "comment", p_body: "本文" }), !fail);
    assert.equal(calls[0], "create_reply");
    assert.equal(calls.includes("get_post_replies_for_display"), !fail);
    assert.equal(calls.includes("refresh"), !fail);
    assert(states.includes(false));
  }
});

test("Repeated submit is locked, and a saved Reply is not retried on reload failure", async () => {
  let release;
  let creates = 0;
  const local = load({ ...React, useState: (initial) => [initial, () => {}], useEffect() {}, useRef: (initial) => ({ current: initial }), useCallback: (fn) => fn });
  const tree = local.ReplyProvider({
    client: { rpc: async (name) => {
      if (name === "create_reply") { creates++; await new Promise((resolve) => { release = resolve; }); return { error: null }; }
      return { error: { message: "reload failed" } };
    } },
    user: { id: "user", role: "user" }, postId: "post", onChange: async () => {}, formatDate() {}, status() {}, children: null,
  });
  const first = tree.props.value.mutate("create_reply", {});
  assert.equal(await tree.props.value.mutate("create_reply", {}), false);
  assert.equal(creates, 1);
  release();
  assert.equal(await first, true, "DB save succeeded, even if follow-up fetch failed");
});

const migration = fs.readFileSync(new URL("../supabase/migrations/20261019_add_comment_replies.sql", import.meta.url), "utf8").replace(/\r/g, "");
const schema = fs.readFileSync(new URL("../supabase/schema.sql", import.meta.url), "utf8").replace(/\r/g, "");
function definition(text, name) {
  text += "\n" + fs.readFileSync(new URL("../supabase/migrations/20261031_post_topics_phase2.sql", import.meta.url), "utf8").replace(/\r/g, "");
  const start = text.lastIndexOf(`create or replace function public.${name}(`);
  assert(start >= 0, name);
  return text.slice(start, text.indexOf("$$;", text.indexOf("as $$", start)) + 3);
}

test("SQL/schema agree: fixed Comment FK, no recursive parent, RLS and RPC-only writes", () => {
  const table = migration.slice(migration.indexOf("create table public.replies"), migration.indexOf("create table public.reply_revisions"));
  assert(table.includes("references public.comments(id) on delete cascade"));
  assert(!table.includes("references public.replies"));
  assert(!migration.includes("parent_reply_id"));
  assert(migration.includes("alter table public.replies enable row level security"));
  assert(migration.includes("revoke all on public.replies, public.reply_revisions from public, anon, authenticated"));
  assert(!/create policy[^;]*?for (insert|update|delete)/.test(migration));
  assert(migration.includes("grant select on public.replies, public.reply_revisions to authenticated"));
  for (const name of ["reply_parent_available", "reply_parent_mutable", "create_reply", "update_reply_with_revision", "soft_delete_reply", "change_reply_hidden", "set_reply_hidden", "clear_reply_hidden", "get_post_replies_for_display", "get_conversation_counts", "touch_topic_activity_from_reply", "prevent_reply_relationship_change"]) assert.equal(definition(schema, name), definition(name === "get_conversation_counts" ? fs.readFileSync(new URL("../supabase/migrations/20261020_post_metrics_and_conversation_ui.sql", import.meta.url), "utf8") : migration, name));
});

test("SQL separates body/delete ownership from moderation; edits preserve OLD body atomically", () => {
  const edit = definition(migration, "update_reply_with_revision");
  const remove = definition(migration, "soft_delete_reply");
  assert(edit.includes("for update"));
  assert(edit.includes("previous.author_id = auth.uid() or public.is_admin()"));
  assert(remove.includes("previous.author_id = auth.uid() or public.is_admin()"));
  assert(!edit.includes("can_moderate()"));
  assert(!remove.includes("can_moderate()"));
  assert(remove.includes("reply_parent_mutable(previous.comment_id)"));
  const parent = definition(migration, "reply_parent_mutable");
  assert(parent.includes("p.deleted_at is null and p.hidden_at is null"));
  assert(!parent.includes("c.hidden_at is null"));
  assert(edit.includes("values (p_reply_id, auth.uid(), previous.body)"));
  assert(edit.includes("updated_at = now()"));
  assert(definition(migration, "change_reply_hidden").includes("not public.can_moderate()"));
  assert(migration.includes("after insert on public.replies"));
  assert(!migration.includes("after update on public.replies"));
  assert(!migration.includes("delete from public.replies"));
});

test("Conversation counts exclude hidden Comment trees while display preserves their Replies", () => {
  const count = definition(migration, "get_conversation_counts");
  const [comments, replies] = count.split("union all");
  assert(comments.includes("c.deleted_at is null and c.hidden_at is null"));
  assert(replies.includes("c.deleted_at is null and c.hidden_at is null and r.deleted_at is null and r.hidden_at is null"));
  const display = definition(migration, "get_post_replies_for_display");
  assert(display.includes("else null end"));
  assert(display.includes("public.is_admin() or r.deleted_at is null"));
  assert(display.includes("order by r.created_at asc, r.id asc"));
  assert(definition(migration, "reply_parent_available").includes("c.deleted_at is null and p.deleted_at is null"));
});

const appSource = fs.readFileSync(new URL("../src/app/components/shareboard-app.tsx", import.meta.url), "utf8");
const ast = ts.createSourceFile("app.tsx", appSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const functions = {};
function visit(node) {
  if (ts.isFunctionDeclaration(node) && node.name) functions[node.name.text] = node.getText(ast);
  ts.forEachChild(node, visit);
}
visit(ast);
function getFunction(name, context) {
  const code = ts.transpileModule(functions[name], { compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React } }).outputText;
  return vm.runInNewContext(code + "\n" + name, context);
}

test("Topic Post cards omit conversations; Post detail keeps hidden Comment's Reply mount", () => {
  const ctx = {
    React, useRouter: () => ({}), usePostViewObserver: () => null,
    postLink: (post) => `/posts/${post.id}`, formatContentDate: () => "日時",
    Link: ({ children }) => children, LinkedText: ({ text }) => text,
    EyeOff: () => null, ContentStatusBadge: () => null, TopicLabels: () => null, TagLabels: () => null, ImportanceBadge: () => null, PostMenu: () => null, CommentMenu: () => null,
    HelpfulButton: () => null, ViewCount: () => null, PostCardHeader: () => null, PostPreviewBody: ({ post }) => post.body, PostImageCount: () => null, PostEngagement: () => "会話数8", ConversationForm: () => null, CommentPhotos: () => null, CommentComposer: () => null, supabase: null, ConversationCount: () => "会話数8",
    ReplyThread: ({ comment }) => `返信領域-${comment.id}`,
  };
  const Card = getFunction("PostCard", ctx);
  const comment = { id: "comment", body: "コメント本文", profiles: {}, is_hidden: false, is_deleted: false };
  const props = { post: { id: "post", body: "投稿本文", comments: [comment], post_images: [], conversationCount: 8 }, controls: {}, user: { id: "viewer", role: "user" }, isAdmin: false, imageUrls: {} };
  const list = renderToStaticMarkup(React.createElement(Card, { ...props, navigable: true }));
  assert(!list.includes("コメント本文"));
  assert(!list.includes("返信領域"));
  assert(list.includes("会話数8"));
  const detail = renderToStaticMarkup(React.createElement(Card, props));
  assert(detail.includes("コメント本文"));
  assert(detail.includes("返信領域-comment"));
  const deleted = renderToStaticMarkup(React.createElement(Card, { ...props, post: { ...props.post, comments: [{ ...comment, is_deleted: true }] } }));
  assert(!deleted.includes("返信領域"));
  assert(!deleted.includes("コメント本文"));
  const hidden = renderToStaticMarkup(React.createElement(Card, { ...props, post: { ...props.post, comments: [{ ...comment, is_hidden: true }] } }));
  assert(hidden.includes("このコメントは運営者により非表示"));
  assert(!hidden.includes("コメント本文"));
  assert(hidden.includes("返信領域-comment"));
});

test("Conversation counts are fetched once for all Post IDs, not per card", async () => {
  let called = 0;
  const attach = getFunction("attachConversationCounts", {
    supabase: { from: () => ({ select: () => ({ in: async () => ({ data: [], error: null }) }) }), rpc: async (name, args) => {
      called++;
      if (name === "get_post_view_counts") return { data: [], error: null };
      assert.equal(name, "get_conversation_counts");
      assert.equal(JSON.stringify(args.p_post_ids), '["one","two"]');
      return { data: [{ post_id: "one", conversation_count: "8" }], error: null };
    } }, canModerate: false, setNotice: () => assert.fail("no error expected"),
  });
  const result = await attach([{ id: "one" }, { id: "two" }]);
  assert.equal(called, 2);
  assert.equal(result[0].conversationCount, 8);
  assert.equal(result[1].conversationCount, 0);
  assert.equal((await attach([])).length, 0);
  assert.equal(called, 2);
  assert.equal((appSource.match(/<ReplyProvider /g) ?? []).length, 1);
});

test("Inactive Reply status must not mark its active parent Post/Comment as inactive", () => {
  const css = fs.readFileSync(new URL("../src/app/globals.css", import.meta.url), "utf8");
  assert(css.includes('article[id^="post-"]:has(> div:first-child [data-content-status="inactive"])'));
  assert(css.includes('div[id^="comment-"]:has(> div:first-child [data-content-status="inactive"])'));
  assert(!css.includes(':has([data-content-status="inactive"])'));
});
