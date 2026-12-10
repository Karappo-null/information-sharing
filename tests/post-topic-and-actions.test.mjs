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
  return vm.runInNewContext(code + "\n" + name, { MAX_RELATED_TOPICS: 3, classificationRetainedCount: 0, ...context });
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
const content = { id: "content", author_id: "author", post_topics: [], post_id: "post" };

test("Multiple Topic labels filter deleted links and stop the parent card click", () => {
  const Labels = getFunction("TopicLabels", { React, Link: ({ href, children, className }) => React.createElement("a", { href, className }, children) });
  const links = [
    { topic_id: "a", topics: { id: "a", title: "A" } },
    { topic_id: "b", topics: { id: "b", title: "B" } },
    { topic_id: "deleted", topics: { id: "deleted", title: "PRIVATE", deleted_at: "2026-10-31" } },
    { topic_id: "filtered", topics: null },
  ];
  const html = renderToStaticMarkup(React.createElement(Labels, { links }));
  assert(html.includes('href="/topics/a"') && html.includes('href="/topics/b"'));
  assert(!html.includes("PRIVATE"));
  assert(renderToStaticMarkup(React.createElement(Labels, { links: links.slice(2) })).includes("関連Topicなし"));
  let stopped = false;
  Labels({ links }).props.children[0].props.onClick({ stopPropagation() { stopped = true; } });
  assert(stopped);
  assert(html.includes("flex-wrap") && html.includes("overflow-wrap:anywhere"));
});

test("Shared Topic selector supports zero, multiple, and removing the initial Topic", () => {
  const Selector = getFunction("TopicSelector", { React });
  let changed;
  const props = { topics: [{ id: "a", title: "A" }, { id: "b", title: "B" }], selected: ["a"], disabled: false, onChange: (value) => { changed = Array.from(value); } };
  const tree = Selector(props);
  const labels = tree.props.children.find(child => child?.type === "div").props.children[0];
  labels[1].props.children[0].props.onChange({ target: { checked: true } });
  assert.deepEqual(changed, ["a", "b"]);
  labels[0].props.children[0].props.onChange({ target: { checked: false } });
  assert.deepEqual(changed, []);
});

test("Topic selectors count to three, block a fourth, and free a slot on removal", () => {
  const Selector = getFunction("TopicSelector", { React });
  const topics = ["a", "b", "c", "d"].map(id => ({ id, title: id }));
  const labels = tree => tree.props.children.find(child => child?.type === "div").props.children[0];
  let selected = ["a", "b", "c"];
  const onChange = ids => { selected = Array.from(ids); };
  let tree = Selector({ topics, selected, onChange, disabled: false });
  assert(renderToStaticMarkup(tree).includes("現在 3 / 3"));
  assert(renderToStaticMarkup(tree).includes("関連トピックは最大3件まで設定できます"));
  assert.equal(labels(tree)[3].props.children[0].props.disabled, true);
  labels(tree)[3].props.children[0].props.onChange({ target: { checked: true } });
  assert.deepEqual(selected, ["a", "b", "c"]);
  labels(tree)[1].props.children[0].props.onChange({ target: { checked: false } });
  tree = Selector({ topics, selected, onChange, disabled: false });
  assert.equal(labels(tree)[3].props.children[0].props.disabled, false);
  labels(tree)[3].props.children[0].props.onChange({ target: { checked: true } });
  assert.deepEqual(selected, ["a", "c", "d"]);
  tree = Selector({ topics, selected: ["a", "a"], retainedCount: 2, onChange, disabled: false });
  assert(renderToStaticMarkup(tree).includes("現在 3 / 3"));
  assert(renderToStaticMarkup(tree).includes("保持中の関連2件"));
  assert.equal(labels(tree)[1].props.children[0].props.disabled, true);
});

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
    canModerate: true, busy: false, changingTopicPost: { id: "post" }, changingTopicIds: [], currentUser: { id: "viewer" },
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
  assert.deepEqual(actions("PostMenu", content, "user", true).map((x) => x.label), ["編集", "関連トピックを編集", "関連タグを編集", "リンクをコピー", "削除"]);
  assert.deepEqual(actions("PostMenu", content, "admin").map((x) => x.label), ["重要にする", "編集", "関連トピックを編集", "関連タグを編集", "リンクをコピー", "運営非表示にする", "削除"]);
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

test("Canonical links are stable with zero, one or multiple related Topics", () => {
  const postLink = getFunction("postLink", {});
  for (const topicIds of [[], ["old-topic"], ["new-topic", "second-topic"]]) {
    const post_topics = topicIds.map(id => ({ topic_id: id, topics: { id, title: id } }));
    assert.equal(postLink({ ...content, post_topics }), "/posts/content");
    assert(!actions("PostMenu", { ...content, post_topics }).find((x) => x.label === "リンクをコピー").disabled);
  }
  assert.equal(getFunction("commentLink", {})(content), "/posts/post#comment-content");
  assert(!actions("CommentMenu", content).find((x) => x.label === "リンクをコピー").disabled);
});

test("Member menus add classification and moderation, never others' editing or deletion", () => {
  assert.deepEqual(actions("PostMenu", content, "member").map((x) => x.label), ["重要にする", "関連トピックを編集", "関連タグを編集", "リンクをコピー", "運営非表示にする"]);
  assert.deepEqual(actions("PostMenu", content, "member", true).map((x) => x.label), ["重要にする", "編集", "関連トピックを編集", "関連タグを編集", "リンクをコピー", "運営非表示にする", "削除"]);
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
        page, currentUser: { id: "author" }, busy: false, composerTopicIds: topicId ? [topicId] : [], composerTopics: [{ id: "topic" }],
        composerTagIds: [], MAX_POST_TAGS: 3, selectedImages: [{ file: {} }], bucket: "post-images",
        supabase: {
          rpc: async (name, values) => { assert.equal(name, "create_post"); assert.deepEqual(Object.keys(values).sort(), ["p_body", "p_topic_ids"]); inserts.push({ table: name, values }); return { data: "new", error: null }; },
          from: (table) => { assert.equal(table, "post_images"); return { insert: (values) => { inserts.push({ table, values }); return Promise.resolve({ error: null }); } }; },
          storage: { from: () => ({ upload: async (_path, _file, options) => { assert.equal(options.contentType, "image/webp"); calls.push("upload"); return { error: null }; } }) },
        },
        FormData: class { get() { return " 本文 "; } }, crypto: { randomUUID: () => "image" },
        setBusy() {}, setNotice: (value) => calls.push(value), clearSelectedImages() {},
        setPostComposerOpen: (value) => { assert.equal(value, false); calls.push("close"); }, setComposerTopicIds() {},
        refreshCurrentPage: async () => calls.push("refresh"),
      };
      await getFunction("createPost", context)({ preventDefault() {}, currentTarget: { reset() {} } });
      assert.deepEqual(Array.from(inserts[0].values.p_topic_ids), topicId ? [topicId] : []);
      assert.equal(inserts[0].values.p_body, "本文");
      assert.equal(inserts[1].table, "post_images");
      assert(calls.includes("upload") && calls.includes("close") && calls.includes("refresh") && calls.includes("投稿しました。"));
    }
  }
});

test("Topic initial selection is limited to active Topic detail", async () => {
  for (const page of ["home", "topics", "posts", "topic", "post", "search", "stats"]) {
    const state = {}, filters = [];
    const query = { select() { return this; }, is(key, value) { filters.push([key, value]); return this; }, order: async () => ({ data: [], error: null }) };
    const context = { page, activeTopic: { id: "topic" }, busy: false, supabase: { from: () => query }, setComposerTopics() {}, setComposerTagIds() {}, setComposerTopicIds: (value) => state.id = value, setComposerTopicsError() {}, setComposerTopicsLoading() {}, setPostComposerOpen() {} };
    await getFunction("openPostComposer", context)();
    assert.deepEqual(Array.from(state.id), page === "topic" ? ["topic"] : []);
    assert.deepEqual(filters, [["deleted_at", null]]);
  }
});

test("Classification save allows owner/member/admin, rejects other users, and can clear active links", async () => {
  for (const [role, owner] of [["user", false], ["user", true], ["member", false], ["admin", false]]) {
    const canModerate = role !== "user";
    const allowed = owner || canModerate;
    const calls = [];
    const context = { currentUser: { id: "viewer" }, canModerate, busy: false, changingTopicPost: { id: "post", author_id: owner ? "viewer" : "other" }, changingTopicIds: [], supabase: { rpc: async (name, values) => { calls.push({ name, values }); return { error: null }; } }, setBusy() {}, setChangingTopicPost() {}, refreshCurrentPage: async () => {}, setNotice() {} };
    await getFunction("savePostTopic", context)({ preventDefault() {} });
    assert.equal(calls.length, allowed ? 1 : 0);
    if (allowed) { assert.equal(calls[0].name, "set_post_topics"); assert.equal(calls[0].values.p_post_id, "post"); assert.deepEqual(Array.from(calls[0].values.p_topic_ids), []); }
  }
});

test("Optional composer can submit when no Topics exist", () => {
  const context = { React, useRef: () => ({ current: null }), useState: () => [null, () => {}], useEffect() {}, X: () => null, Plus: () => null, ImagePlus: () => null, MAX_IMAGE_COUNT: 4, TopicSelector: getFunction("TopicSelector", { React }) };
  const Composer = getFunction("PostComposer", context);
  const html = renderToStaticMarkup(React.createElement(Composer, { topics: [], topicIds: [], onTopicChange() {}, topicsLoading: false, topicsError: null, close() {}, submit() {}, busy: false, imageInputRef: { current: null }, selectedImages: [], addSelectedImages() {}, removeSelectedImage() {} }));
  assert(html.includes("関連トピック（任意・最大3件）"));
  assert(html.includes("トピックがなくても投稿できます。"));
  assert(!html.includes('disabled=""'));
});

test("Latest migration definitions match the final schema", () => {
  const schema = fs.readFileSync(path.join(root, "supabase/schema.sql"), "utf8");
  const optional = fs.readFileSync(path.join(root, "supabase/migrations/20261014_optional_post_topic.sql"), "utf8");
  const member = fs.readFileSync(path.join(root, "supabase/migrations/20261014_member_moderation_and_post_detail.sql"), "utf8");
  const migration = optional + "\n" + member + "\n" + fs.readFileSync(new URL("../supabase/migrations/20261031_post_topics_phase2.sql", import.meta.url), "utf8").replace(/\r/g, "") + "\n" + fs.readFileSync(new URL("../supabase/migrations/20261101_limit_post_topics_to_three.sql", import.meta.url), "utf8") + "\n" + fs.readFileSync(new URL("../supabase/migrations/20261208_post_importance.sql", import.meta.url), "utf8");
  const definition = (text, name) => {
    text = text.replace(/\r/g, "");
    const start = text.lastIndexOf("create or replace function public." + name + "("); assert(start >= 0);
    const bodyStart = text.indexOf("as $$", start);
    return text.slice(start, text.indexOf("$$;", bodyStart + 5) + 3);
  };
  for (const name of ["prevent_post_relationship_change", "set_post_topics", "create_post", "get_post_topic_edit_state", "enforce_post_topic_limit", "get_post_for_display", "get_topic_posts_for_display", "record_post_view", "touch_topic_activity_from_link", "get_public_stats", "can_moderate", "set_post_hidden", "clear_post_hidden", "set_comment_hidden", "clear_comment_hidden"]) {
    assert.equal(definition(migration, name), definition(schema, name));
  }
  // Body/owner and Topic administration permissions deliberately retain is_admin.
  for (const name of ["update_post_with_revision", "update_comment_with_revision", "soft_delete_post", "soft_delete_comment", "soft_delete_topic"]) {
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
    ContentStatusBadge: () => null, TopicLabels: () => null, TagLabels: () => null, ImportanceBadge: () => null, PostMenu: () => null, CommentMenu: () => null,
    PostCardHeader: () => null, PostPreviewBody: ({ post }) => post.body, PostImageCount: () => null, PostEngagement: () => null, ConversationForm: () => null, CommentPhotos: () => null, CommentComposer: () => null, supabase: null, ConversationCount: () => null, ReplyThread: () => null,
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
    EyeOff: () => null, ContentStatusBadge: () => null, TopicLabels: () => null, TagLabels: () => null, ImportanceBadge: () => null, PostMenu: () => null, CommentMenu: () => null,
    PostCardHeader: () => null, PostPreviewBody: ({ post }) => post.body, PostImageCount: () => null, PostEngagement: () => null, ConversationForm: () => null, CommentPhotos: () => null, CommentComposer: () => null, supabase: null, ConversationCount: () => null, ReplyThread: () => null,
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
