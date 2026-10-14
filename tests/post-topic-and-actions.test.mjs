import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const source = fs.readFileSync(path.join(root, "src/app/components/shareboard-app.tsx"), "utf8");
const ast = ts.createSourceFile("app.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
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

function actions(name, content, role = "user", owner = false, parentInactive = false, topicId = "topic") {
  let result;
  const user = { id: owner ? content.author_id : "other", role };
  const controls = { user, parentInactive, onEdit() {}, onDelete() {}, onChangeTopic() {}, onModerate() {}, onCopy() {}, onEditComment() {}, onDeleteComment() {} };
  const context = { React, ContentActionsMenu: (props) => { result = props.items; return null; }, postLink: getFunction("postLink", {}) };
  const component = getFunction(name, context);
  renderToStaticMarkup(React.createElement(component, name === "PostMenu" ? { post: content, controls } : { comment: content, topicId, controls }));
  return Array.from(result);
}
const content = { id: "content", author_id: "author", topic_id: "topic" };

test("Post menus distinguish other users, owners and admins", () => {
  assert.deepEqual(actions("PostMenu", content).map((x) => x.label), ["リンクをコピー"]);
  assert.deepEqual(actions("PostMenu", content, "user", true).map((x) => x.label), ["編集", "リンクをコピー", "削除"]);
  assert.deepEqual(actions("PostMenu", content, "admin").map((x) => x.label), ["編集", "トピックを変更", "リンクをコピー", "運営非表示にする", "削除"]);
});

test("Comment menus reuse permissions without Topic changes", () => {
  assert.deepEqual(actions("CommentMenu", content).map((x) => x.label), ["リンクをコピー"]);
  assert.deepEqual(actions("CommentMenu", content, "user", true).map((x) => x.label), ["編集", "リンクをコピー", "削除"]);
  assert.deepEqual(actions("CommentMenu", content, "admin").map((x) => x.label), ["編集", "リンクをコピー", "運営非表示にする", "削除"]);
});

test("Inactive content cannot be edited and admin can unhide", () => {
  for (const name of ["PostMenu", "CommentMenu"]) {
    assert.deepEqual(actions(name, { ...content, is_deleted: true }, "admin").map((x) => x.label), ["リンクをコピー"]);
    assert.deepEqual(actions(name, { ...content, is_hidden: true }, "admin").map((x) => x.label), ["リンクをコピー", "運営非表示を解除", "削除"]);
    assert.deepEqual(actions(name, content, "admin", false, true).map((x) => x.label), ["リンクをコピー"]);
  }
});

test("Unclassified content never produces /topics/null URLs", () => {
  assert.equal(getFunction("postLink", {})({ ...content, topic_id: null }), null);
  assert(actions("PostMenu", { ...content, topic_id: null }).find((x) => x.label === "リンクをコピー").disabled);
  assert(actions("CommentMenu", content, "user", false, false, null).find((x) => x.label === "リンクをコピー").disabled);
});

test("Optional Topic creation preserves image upload and refresh on every page", async () => {
  for (const page of ["home", "topics", "posts", "topic", "search", "stats"]) {
    for (const topicId of ["", "topic"]) {
      const inserts = [], calls = [];
      const context = {
        page, currentUser: { id: "author" }, busy: false, composerTopicId: topicId, composerTopics: [{ id: "topic" }],
        selectedImages: [{ file: {} }], bucket: "post-images",
        supabase: {
          from: (table) => ({ insert: (values) => { inserts.push({ table, values }); return table === "posts" ? { select: () => ({ single: async () => ({ data: { id: "new" }, error: null }) }) } : Promise.resolve({ error: null }); } }),
          storage: { from: () => ({ upload: async (_path, _file, options) => { assert.equal(options.contentType, "image/webp"); calls.push("upload"); return { error: null }; } }) },
        },
        FormData: class { get() { return " 本文 "; } }, crypto: { randomUUID: () => "image" },
        setBusy() {}, setNotice: (value) => calls.push(value), clearSelectedImages() {},
        setPostComposerOpen: (value) => { assert.equal(value, false); calls.push("close"); }, setComposerTopicId() {},
        refreshCurrentPage: async () => calls.push("refresh"),
      };
      await getFunction("createPost", context)({ preventDefault() {}, currentTarget: { reset() {} } });
      assert.equal(inserts[0].values.topic_id, topicId || null);
      assert.equal(inserts[0].values.body, "本文");
      assert.equal(inserts[1].table, "post_images");
      assert(calls.includes("upload") && calls.includes("close") && calls.includes("refresh") && calls.includes("投稿しました。"));
    }
  }
});

test("Topic initial selection is limited to active Topic detail", async () => {
  for (const page of ["home", "topics", "posts", "topic", "search", "stats"]) {
    const state = {}, filters = [];
    const query = { select() { return this; }, is(key, value) { filters.push([key, value]); return this; }, order: async () => ({ data: [], error: null }) };
    const context = { page, activeTopic: { id: "topic" }, busy: false, supabase: { from: () => query }, setComposerTopics() {}, setComposerTopicId: (value) => state.id = value, setComposerTopicsError() {}, setComposerTopicsLoading() {}, setPostComposerOpen() {} };
    await getFunction("openPostComposer", context)();
    assert.equal(state.id, page === "topic" ? "topic" : "");
    assert.deepEqual(filters, [["deleted_at", null], ["hidden_at", null]]);
  }
});

test("Classification save requires admin and permits clearing the Topic", async () => {
  for (const admin of [false, true]) {
    const calls = [];
    const context = { isAdmin: admin, busy: false, changingTopicPost: { id: "post" }, changingTopicId: "", supabase: { rpc: async (name, values) => { calls.push({ name, values }); return { error: null }; } }, setBusy() {}, setChangingTopicPost() {}, refreshCurrentPage: async () => {}, setNotice() {} };
    await getFunction("savePostTopic", context)({ preventDefault() {} });
    assert.equal(calls.length, admin ? 1 : 0);
    if (admin) { assert.equal(calls[0].name, "set_post_topic"); assert.equal(calls[0].values.p_post_id, "post"); assert.equal(calls[0].values.p_topic_id, null); }
  }
});

test("Optional composer can submit when no Topics exist", () => {
  const context = { React, useRef: () => ({ current: null }), useState: () => [null, () => {}], useEffect() {}, X: () => null, Plus: () => null, ImagePlus: () => null, MAX_IMAGE_COUNT: 4 };
  const Composer = getFunction("PostComposer", context);
  const html = renderToStaticMarkup(React.createElement(Composer, { topics: [], topicId: "", onTopicChange() {}, topicsLoading: false, topicsError: null, close() {}, submit() {}, busy: false, imageInputRef: { current: null }, selectedImages: [], addSelectedImages() {}, removeSelectedImage() {} }));
  assert(html.includes("関連トピック（任意）"));
  assert(html.includes("トピックがなくても投稿できます。"));
  assert(!html.includes('disabled=""'));
});

test("Migration function definitions match the final schema", () => {
  const schema = fs.readFileSync(path.join(root, "supabase/schema.sql"), "utf8");
  const migration = fs.readFileSync(path.join(root, "supabase/migrations/20261014_optional_post_topic.sql"), "utf8");
  const definition = (text, name) => { text = text.replace(/\r/g, ""); const start = text.indexOf("create or replace function public." + name + "("); assert(start >= 0); return text.slice(start, text.indexOf("\n$$;", start) + 4); };
  for (const name of ["prevent_post_relationship_change", "set_post_topic", "get_post_for_display", "record_post_view", "touch_topic_activity_from_post", "get_public_stats"]) {
    assert.equal(definition(migration, name), definition(schema, name));
  }
  assert(migration.includes("alter table public.posts alter column topic_id drop not null"));
});
