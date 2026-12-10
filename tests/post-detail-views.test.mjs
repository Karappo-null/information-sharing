import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { formatAppDate } from "./helpers/date-time.mjs";

const recorderSource = fs.readFileSync(new URL("../src/app/components/post-detail-view-recorder.tsx", import.meta.url), "utf8");
const compiled = ts.transpileModule(recorderSource, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
function mountRecorder() {
  let lastDeps, cleanup;
  const pending = [], calls = [], warnings = [];
  const exports = {};
  const client = { rpc: async (name, args) => { calls.push([name, args]); return { error: null }; } };
  vm.runInNewContext(compiled, {
    exports, console: { warn: (...args) => warnings.push(args) },
    require: () => ({ useEffect: (run, deps) => {
      if (lastDeps && deps.every((value, index) => Object.is(value, lastDeps[index]))) return;
      cleanup?.(); lastDeps = deps; pending.push(run);
    } }),
  });
  return {
    client, calls, warnings,
    render(props = {}) { assert.equal(exports.default({ client, postId: "post", userId: "viewer", enabled: true, ...props }), null); while (pending.length) cleanup = pending.shift()(); },
    unmount() { cleanup?.(); lastDeps = undefined; },
  };
}

test("Detail visits record only the Post ID; ordinary refresh/rerender does not repeat", async () => {
  const app = mountRecorder();
  app.render(); app.render(); app.render();
  await Promise.resolve();
  assert.equal(app.calls.length, 1);
  assert.equal(app.calls[0][0], "record_post_detail_view");
  assert.equal(JSON.stringify(app.calls[0][1]), '{"p_post_id":"post"}');
  app.render({ postId: "another" });
  assert.equal(app.calls.length, 2);
  app.render({ postId: "another", userId: "another-user" });
  assert.equal(app.calls.length, 3);
});

test("Disabled placeholder does not record; revisits/remounts are sent for DB deduplication", () => {
  const app = mountRecorder();
  app.render({ enabled: false });
  assert.equal(app.calls.length, 0);
  app.render();
  assert.equal(app.calls.length, 1);
  app.unmount(); app.render();
  assert.equal(app.calls.length, 2);
});

test("A logging error is non-blocking and does not output raw user/Post data", async () => {
  const app = mountRecorder();
  app.client.rpc = async () => ({ error: { code: "PGRST202", message: "private details", details: "user info" } });
  app.render();
  await new Promise(setImmediate);
  assert.equal(app.warnings.length, 1);
  assert.equal(JSON.stringify(app.warnings[0][1]), '{"code":"PGRST202"}');
  const rejected = mountRecorder();
  rejected.client.rpc = async () => { throw new Error("network error"); };
  rejected.render();
  await new Promise(setImmediate);
  assert.equal(rejected.warnings.length, 1);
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

test("Home/Posts/Topic/search Post cards omit Comment bodies; detail preserves conversation", () => {
  const commentText = "COMMENT_BODY_MUST_NOT_APPEAR_IN_LISTS";
  const post = { id: "post", body: "投稿本文", comments: [{ id: "comment", body: commentText }], post_images: [] };
  const context = {
    React, useRouter: () => ({}), useRef: React.useRef, useState: React.useState, useEffect: React.useEffect,
    usePostViewObserver: () => null, postLink: (post) => `/posts/${post.id}`,
    Link: ({ children }) => children, LinkedText: ({ text }) => text, ReplyThread: () => null,
    HomeSection: ({ children }) => React.createElement("section", null, children), SortSwitch: () => null, SectionTitle: () => null, TopicCard: () => null, Empty: () => null,
    PostMenu: () => null, CommentMenu: () => null, ContentStatusBadge: () => null, TopicLabels: () => null, TagLabels: () => null, ImportanceBadge: () => null,
    PostEngagement: () => null, ConversationForm: () => null, CommentPhotos: () => null, CommentComposer: () => null, supabase: null, ConversationCount: () => "会話数", HelpfulButton: () => null, ViewCount: () => null,
    formatDate: () => "日時", formatContentDate: () => "日時",
  };
  context.PostCardHeader = getFunction("PostCardHeader", context);
  context.PostPreviewBody = getFunction("PostPreviewBody", context);
  context.PostImageCount = getFunction("PostImageCount", context);
  context.HomePostSummary = getFunction("HomePostSummary", context);
  context.PostGrid = getFunction("PostGrid", context);
  for (const name of ["Home", "PostList", "PostGrid", "SearchPosts"]) {
    const Component = getFunction(name, context);
    const html = renderToStaticMarkup(React.createElement(Component, { topics: [], posts: [post], controls: {}, onPostVisible() {} }));
    assert(html.includes("投稿本文"));
    assert(!html.includes(commentText), name);
  }
  const Card = getFunction("PostCard", context);
  for (const role of ["user", "member", "admin"]) {
    const props = { post, controls: {}, user: { id: "viewer", role }, isAdmin: role === "admin", imageUrls: {} };
    assert(!renderToStaticMarkup(React.createElement(Card, { ...props, navigable: true })).includes(commentText));
    assert(renderToStaticMarkup(React.createElement(Card, props)).includes(commentText));
  }
  // The recorder is inside the loaded-Post branch, never an observer or mutation handler.
  assert.equal((appSource.match(/<PostDetailViewRecorder /g) ?? []).length, 1);
  assert(appSource.indexOf("if (!currentUser) return <AuthScreen") < appSource.indexOf("<PostDetailViewRecorder "));
  assert(!functions.refreshCurrentPage.includes("record_post_detail_view"));
  assert(!functions.usePostViewObserver.includes("record_post_detail_view"));
});

test("Content dates use unpadded month/day/hour and padded minutes including midnight", () => {
  const format = getFunction("formatContentDate", { formatAppDate });
  for (const [hour, minute, expected] of [[3, 4, "1/2 3:04"], [0, 0, "1/2 0:00"], [13, 45, "1/2 13:45"]]) {
    assert.equal(format(new Date(new Date().getFullYear(), 0, 2, hour, minute).toISOString()), expected);
  }
  assert.equal(format(new Date(2020, 0, 2, 3, 4).toISOString()), "2020/1/2 3:04");
});

const migration = fs.readFileSync(new URL("../supabase/migrations/20261020_add_post_detail_views.sql", import.meta.url), "utf8").replace(/\r/g, "");
const schema = fs.readFileSync(new URL("../supabase/schema.sql", import.meta.url), "utf8").replace(/\r/g, "");
test("Detail events are separate, private and RPC-only, without changing impressions", () => {
  assert(migration.includes("create table public.post_detail_views"));
  assert(migration.includes("references public.posts(id) on delete cascade"));
  assert(migration.includes("references public.profiles(id) on delete cascade"));
  assert(migration.includes("alter table public.post_detail_views enable row level security"));
  assert(migration.includes("revoke all on public.post_detail_views from public, anon, authenticated"));
  assert(!/grant\s+(select|insert|update|delete|all)\s+on\s+public.post_detail_views/i.test(migration));
  assert(!migration.includes("create policy"));
  assert(migration.includes("security definer set search_path = public"));
  assert(migration.includes("revoke all on function public.record_post_detail_view(uuid) from public, anon, authenticated"));
  assert(migration.includes("grant execute on function public.record_post_detail_view(uuid) to authenticated"));
  assert(!migration.includes("alter table public.post_views"));
  assert(!migration.includes("insert into public.post_views"));
  const latest = fs.readFileSync(new URL("../supabase/migrations/20261031_post_topics_phase2.sql", import.meta.url), "utf8").replace(/\r/g, "");
  const functionOnly = text => text.slice(text.indexOf("create or replace function public.record_post_detail_view("), text.indexOf("$;", text.indexOf("create or replace function public.record_post_detail_view(")) + 3);
  assert.equal(functionOnly(latest), functionOnly(schema));
});

test("SQL assigns actual viewer/time, deduplicates under lock, allows own and all normal roles", () => {
  assert(migration.includes("viewer uuid := auth.uid()"));
  assert(migration.includes("if viewer is null or not exists"));
  assert(migration.includes("dedup_window constant interval := interval '1 minute'"));
  assert(migration.includes("v.post_id = p_post_id and v.user_id = viewer"));
  assert(migration.includes("v.viewed_at >= recorded_at - dedup_window"));
  assert(migration.indexOf("pg_advisory_xact_lock") < migration.indexOf("recorded_at := clock_timestamp()"));
  assert(migration.includes("values (p_post_id, viewer, recorded_at)"));
  assert(!migration.includes("p_user_id"));
  assert(!migration.includes("author_id"));
  assert(migration.includes("return false"));
  assert(migration.includes("return true"));
  assert(!migration.includes("last_activity_at"));
});
