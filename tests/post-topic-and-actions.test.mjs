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

function actions(name, content, role = "user", owner = false, parentInactive = false) {
  let result;
  const user = { id: owner ? content.author_id : "other", role };
  const controls = { user, parentInactive, onEdit() {}, onDelete() {}, onChangeTopic() {}, onModerate() {}, onCopy() {}, onEditComment() {}, onDeleteComment() {} };
  const context = { React, ContentActionsMenu: (props) => { result = props.items; return null; }, postLink: getFunction("postLink", {}), commentLink: getFunction("commentLink", {}) };
  const component = getFunction(name, context);
  renderToStaticMarkup(React.createElement(component, name === "PostMenu" ? { post: content, controls } : { comment: content, controls }));
  return Array.from(result);
}
const content = { id: "content", author_id: "author", topic_id: "topic", post_id: "post" };

test("Operation errors retain the DB code and message, not sensitive details", () => {
  const message = getFunction("operationErrorMessage", {});
  assert.equal(message("失敗", { code: "42501", message: "permission denied", details: "private row", hint: "internal" }), "失敗（42501: permission denied）");
  assert.equal(message("失敗", { message: "Failed to fetch" }), "失敗（Failed to fetch）");
  for (const error of [null, undefined, "unknown", {}, { message: 123 }]) assert.equal(message("失敗", error), "失敗");
});

test("Member moderation failures surface RPC errors and always release busy state", async () => {
  for (const target of ["post", "comment"]) {
    for (const hidden of [false, true]) {
      const calls = [], notices = [], busyStates = [];
      const context = {
        canModerate: true, busy: false, window: { prompt: () => "理由" },
        supabase: { rpc: async (name, args) => { calls.push([name, args]); return { error: { code: "P0001", message: "not authorized" } }; } },
        setBusy: (value) => busyStates.push(value), setNotice: (value) => notices.push(value),
        operationErrorMessage: getFunction("operationErrorMessage", {}),
        refreshCurrentPage: async () => assert.fail("Failed RPC must not refresh"),
      };
      await getFunction("moderateContent", context)(target, "target-id", hidden);
      assert.equal(calls[0][0], `${hidden ? "clear" : "set"}_${target}_hidden`);
      assert.equal(calls[0][1][`p_${target}_id`], "target-id");
      assert(notices[0].includes("P0001: not authorized"));
      assert.deepEqual(busyStates, [true, false]);
    }
  }
  const notices = [], busyStates = [];
  await getFunction("savePostTopic", {
    canModerate: true, busy: false, changingTopicPost: { id: "post" }, changingTopicId: "",
    supabase: { rpc: async () => ({ error: { code: "42501", message: "permission denied" } }) },
    setBusy: (value) => busyStates.push(value), setNotice: (value) => notices.push(value),
    operationErrorMessage: getFunction("operationErrorMessage", {}),
    setChangingTopicPost: () => assert.fail("Failed save must retain dialog"),
    refreshCurrentPage: async () => assert.fail("Failed RPC must not refresh"),
  })({ preventDefault() {} });
  assert(notices[0].includes("42501: permission denied"));
  assert.deepEqual(busyStates, [true, false]);
});

test("Moderation uses the same RPC payload for member/admin, user cannot execute", async () => {
  for (const role of ["user", "member", "admin"]) {
    for (const target of ["post", "comment"]) {
      for (const hidden of [false, true]) {
        const calls = [], busyStates = [];
        let refreshed = 0;
        const canModerate = role === "member" || role === "admin";
        await getFunction("moderateContent", {
          canModerate, busy: false, window: { prompt: () => "理由" },
          supabase: { rpc: async (name, args) => { calls.push([name, args]); return { error: null }; } },
          setBusy: (value) => busyStates.push(value), setNotice: () => assert.fail("Successful RPC must not show errors"),
          refreshCurrentPage: async () => { refreshed++; },
          operationErrorMessage: getFunction("operationErrorMessage", {}),
        })(target, "target-id", hidden);
        assert.equal(calls.length, canModerate ? 1 : 0);
        assert.equal(refreshed, canModerate ? 1 : 0);
        if (canModerate) {
          assert.equal(calls[0][0], `${hidden ? "clear" : "set"}_${target}_hidden`);
          const expected = { [`p_${target}_id`]: "target-id", ...(!hidden ? { p_reason: "理由" } : {}) };
          assert.deepEqual(JSON.parse(JSON.stringify(calls[0][1])), expected);
          assert.deepEqual(busyStates, [true, false]);
        }
      }
    }
  }
});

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

test("Canonical links are stable when Topic changes or is unset", () => {
  const postLink = getFunction("postLink", {});
  for (const topic_id of [null, "old-topic", "new-topic"]) {
    assert.equal(postLink({ ...content, topic_id }), "/posts/content");
    assert(!actions("PostMenu", { ...content, topic_id }).find((x) => x.label === "リンクをコピー").disabled);
  }
  assert.equal(getFunction("commentLink", {})(content), "/posts/post#comment-content");
  assert(!actions("CommentMenu", content).find((x) => x.label === "リンクをコピー").disabled);
});

test("Member menus add classification and moderation, never others' editing or deletion", () => {
  assert.deepEqual(actions("PostMenu", content, "member").map((x) => x.label), ["トピックを変更", "リンクをコピー", "運営非表示にする"]);
  assert.deepEqual(actions("PostMenu", content, "member", true).map((x) => x.label), ["編集", "トピックを変更", "リンクをコピー", "運営非表示にする", "削除"]);
  assert.deepEqual(actions("CommentMenu", content, "member").map((x) => x.label), ["リンクをコピー", "運営非表示にする"]);
  assert.deepEqual(actions("CommentMenu", content, "member", true).map((x) => x.label), ["編集", "リンクをコピー", "運営非表示にする", "削除"]);
  for (const name of ["PostMenu", "CommentMenu"]) {
    assert.deepEqual(actions(name, { ...content, is_hidden: true }, "member").map((x) => x.label), ["リンクをコピー", "運営非表示を解除"]);
    assert.deepEqual(actions(name, { ...content, is_deleted: true }, "member").map((x) => x.label), ["リンクをコピー"]);
  }
});

test("Optional Topic creation preserves image upload and refresh on every page", async () => {
  for (const page of ["home", "topics", "posts", "topic", "post", "search", "stats"]) {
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
  for (const page of ["home", "topics", "posts", "topic", "post", "search", "stats"]) {
    const state = {}, filters = [];
    const query = { select() { return this; }, is(key, value) { filters.push([key, value]); return this; }, order: async () => ({ data: [], error: null }) };
    const context = { page, activeTopic: { id: "topic" }, busy: false, supabase: { from: () => query }, setComposerTopics() {}, setComposerTopicId: (value) => state.id = value, setComposerTopicsError() {}, setComposerTopicsLoading() {}, setPostComposerOpen() {} };
    await getFunction("openPostComposer", context)();
    assert.equal(state.id, page === "topic" ? "topic" : "");
    assert.deepEqual(filters, [["deleted_at", null], ["hidden_at", null]]);
  }
});

test("Classification save requires member/admin and permits clearing the Topic", async () => {
  for (const role of ["user", "member", "admin"]) {
    const allowed = role !== "user";
    const calls = [];
    const context = { canModerate: allowed, busy: false, changingTopicPost: { id: "post" }, changingTopicId: "", supabase: { rpc: async (name, values) => { calls.push({ name, values }); return { error: null }; } }, setBusy() {}, setChangingTopicPost() {}, refreshCurrentPage: async () => {}, setNotice() {} };
    await getFunction("savePostTopic", context)({ preventDefault() {} });
    assert.equal(calls.length, allowed ? 1 : 0);
    if (allowed) { assert.equal(calls[0].name, "set_post_topic"); assert.equal(calls[0].values.p_post_id, "post"); assert.equal(calls[0].values.p_topic_id, null); }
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

test("Latest migration definitions match the final schema", () => {
  const schema = fs.readFileSync(path.join(root, "supabase/schema.sql"), "utf8");
  const optional = fs.readFileSync(path.join(root, "supabase/migrations/20261014_optional_post_topic.sql"), "utf8");
  const member = fs.readFileSync(path.join(root, "supabase/migrations/20261014_member_moderation_and_post_detail.sql"), "utf8");
  const migration = optional + "\n" + member;
  const definition = (text, name) => {
    text = text.replace(/\r/g, "");
    const start = text.lastIndexOf("create or replace function public." + name + "("); assert(start >= 0);
    const bodyStart = text.indexOf("as $$", start);
    return text.slice(start, text.indexOf("$$;", bodyStart + 5) + 3);
  };
  for (const name of ["prevent_post_relationship_change", "set_post_topic", "get_post_for_display", "get_topic_posts_for_display", "record_post_view", "touch_topic_activity_from_post", "get_public_stats", "can_moderate", "set_post_hidden", "clear_post_hidden", "set_comment_hidden", "clear_comment_hidden"]) {
    assert.equal(definition(migration, name), definition(schema, name));
  }
  // Body/owner and Topic administration permissions deliberately retain is_admin.
  for (const name of ["update_post_with_revision", "update_comment_with_revision", "soft_delete_post", "soft_delete_comment", "soft_delete_topic", "set_topic_hidden", "clear_topic_hidden"]) {
    assert(!definition(schema, name).includes("can_moderate"));
    assert(definition(schema, name).includes("is_admin"));
  }
  assert(!member.includes("update public.profiles"));
  assert(!/create policy[^\n]*for update/i.test(member));
  assert(member.includes("profiles.role CHECK must allow user/member/admin"));
});

class FakeElement {
  constructor(interactive = false) { this.interactive = interactive; }
  closest(selector) { assert(selector.includes('button') && selector.includes('data-no-post-navigation')); return this.interactive ? {} : null; }
}
test("Post card navigation ignores explicit controls", () => {
  const navigate = getFunction("shouldNavigatePostCard", { Element: FakeElement });
  assert.equal(navigate(new FakeElement(false)), true);
  assert.equal(navigate(new FakeElement(true)), false);
  assert.equal(navigate(null), false);
});

test("Topic Post cards navigate without intercepting controls, detail cards stay put", () => {
  const calls = [];
  const context = {
    React, useRouter: () => ({ push: (href) => calls.push(href) }), usePostViewObserver: () => null,
    shouldNavigatePostCard: getFunction("shouldNavigatePostCard", { Element: FakeElement }),
    postLink: getFunction("postLink", {}), window: { getSelection: () => ({ toString: () => "" }) },
    ContentStatusBadge: () => null, PostMenu: () => null, CommentMenu: () => null,
    PostEngagement: () => null, ConversationForm: () => null, CommentPhotos: () => null, CommentComposer: () => null, supabase: null, ConversationCount: () => null, ReplyThread: () => null,
    Link: () => null, LinkedText: ({ text }) => text, HelpfulButton: () => null, ViewCount: () => null, formatContentDate: () => "",
  };
  const Card = getFunction("PostCard", context);
  const props = { post: { ...content, comments: [], post_images: [], body: "本文" }, user: { id: "other", role: "user" }, controls: {}, isAdmin: false };
  const card = Card({ ...props, navigable: true });
  card.props.onClick({ target: new FakeElement(true) }); assert.equal(calls.length, 0);
  card.props.onClick({ target: new FakeElement(false) }); assert.equal(calls[0], "/posts/content");
  Card({ ...props, navigable: false }).props.onClick({ target: new FakeElement(false) }); assert.equal(calls.length, 1);
});

test("Hidden content renders a placeholder for user, original content for member", () => {
  const context = {
    React, useRouter: () => ({}), usePostViewObserver: () => null,
    postLink: getFunction("postLink", {}),
    EyeOff: () => null, ContentStatusBadge: () => null, PostMenu: () => null, CommentMenu: () => null,
    PostEngagement: () => null, ConversationForm: () => null, CommentPhotos: () => null, CommentComposer: () => null, supabase: null, ConversationCount: () => null, ReplyThread: () => null,
    Link: () => null, LinkedText: ({ text }) => text, HelpfulButton: () => null, ViewCount: () => null, formatContentDate: () => "",
  };
  const Card = getFunction("PostCard", context);
  const post = { ...content, body: "運営確認用の本文", is_hidden: true, comments: [], post_images: [] };
  const props = { post, controls: {}, isAdmin: false, imageUrls: {} };
  const normal = renderToStaticMarkup(React.createElement(Card, { ...props, user: { id: "other", role: "user" } }));
  const member = renderToStaticMarkup(React.createElement(Card, { ...props, user: { id: "other", role: "member" } }));
  assert(!normal.includes(post.body)); assert(normal.includes("運営者により非表示"));
  assert(member.includes(post.body));
});
