import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { createRequire } from "node:module";
import ts from "typescript";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const require = createRequire(import.meta.url);
const source = fs.readFileSync(new URL("../src/app/components/linked-text.tsx", import.meta.url), "utf8");
const exports = {};
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
const LinkedText = vm.runInNewContext(compiled + "\nexports.default", { exports, require, URL });
const render = (text) => renderToStaticMarkup(React.createElement(LinkedText, { text }));

test("HTTP(S) links preserve Japanese text, spaces and line breaks", () => {
  const html = render("資料はこちらです。\nhttps://example.com/test\nhttp://example.org?q=1&v=2\n日本語の続き");
  assert(html.includes("資料はこちらです。\n"));
  assert(html.includes('href="https://example.com/test"'));
  assert(html.includes('href="http://example.org?q=1&amp;v=2"'));
  assert.equal((html.match(/target="_blank" rel="noopener noreferrer"/g) ?? []).length, 2);
  assert(html.includes("whitespace-pre-wrap [overflow-wrap:anywhere]"));
});

test("Long words/URLs are not shortened or changed; prose punctuation is not linked", () => {
  const longWord = "A".repeat(150);
  const longUrl = "https://example.com/" + "a".repeat(200);
  const html = render(`${longWord}\n（${longUrl}）。(http://example.com/a_(b)).`);
  assert(html.includes(longWord));
  assert(html.includes(`href="${longUrl}"`));
  assert(html.includes('href="http://example.com/a_(b)"'));
  assert(!html.includes('href="http://example.com/a_(b))."'));
});

test("HTML remains escaped; unsafe/non-HTTP schemes are not linked", () => {
  const html = render('<script>alert(1)</script> <img src=x onerror=alert(1)> javascript:alert(1) data:text/html,test mailto:a@example.com ftp://example.com');
  assert(!html.includes("<script"));
  assert(!html.includes("<img"));
  assert(html.includes("&lt;script&gt;"));
  assert(!html.includes("<a "));
  assert(!render("https://\nhttp://").includes("<a "));
});

test("Link click stops card navigation without preventing the new tab default", () => {
  const tree = LinkedText({ text: "https://example.com" });
  const anchor = tree.props.children.find((child) => child.type === "a");
  let stopped = false;
  anchor.props.onClick({ stopPropagation() { stopped = true; }, preventDefault() { assert.fail("Do not suppress external navigation"); } });
  assert(stopped);
});

const app = fs.readFileSync(new URL("../src/app/components/shareboard-app.tsx", import.meta.url), "utf8");
const ast = ts.createSourceFile("app.tsx", app, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const functions = {};
function visit(node) {
  if (ts.isFunctionDeclaration(node) && node.name) functions[node.name.text] = node.getText(ast);
  ts.forEachChild(node, visit);
}
visit(ast);
const context = {
  React, LinkedText, useRouter: () => ({ push() {} }),
  useRef: () => ({ current: null }), useState: () => [false, () => {}], useEffect() {},
  usePostViewObserver: () => null, postLink: (post) => `/posts/${post.id}`, commentLink: (comment) => `/posts/${comment.post_id}#comment-${comment.id}`,
  Link: ({ href, children }) => React.createElement("a", { href }, children),
  PostMenu: () => null, CommentMenu: () => null, ContentStatusBadge: () => null, TopicLabels: () => null, TagLabels: () => null, ImportanceBadge: () => null,
  PostEngagement: () => null, ConversationForm: () => null, CommentPhotos: () => null, CommentComposer: () => null, supabase: null, ConversationCount: () => null, ReplyThread: () => null,
  HelpfulButton: () => null, ViewCount: () => null, formatDate: () => "日時", formatContentDate: () => "日時",
};
for (const name of ["PostCardHeader", "PostPreviewBody", "PostImageCount", "HomePostSummary"]) {
  const code = ts.transpileModule(functions[name], { compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React } }).outputText;
  context[name] = vm.runInNewContext(code + "\n" + name, context);
}
const body = "日本語 " + "A".repeat(150) + "\nhttps://example.com/" + "a".repeat(200);
const comment = { id: "comment", post_id: "post", body, author_id: "other", created_at: "2026-10-17" };
const post = { id: "post", body, post_topics: [], created_at: "2026-10-17", comments: [comment], post_images: [] };

test("All Post/Comment surfaces use links without nested anchors and retain clamp", () => {
  for (const name of ["HomePostSummary", "SearchPosts", "SearchComments", "PostCard"]) {
    const code = ts.transpileModule(functions[name], { compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React } }).outputText;
    const Component = vm.runInNewContext(code + "\n" + name, context);
    const html = renderToStaticMarkup(React.createElement(Component, {
      post, posts: [post], comments: [{ ...comment, posts: post }], controls: {}, user: { id: "user", role: "user" },
      isAdmin: false, imageUrls: {}, onPostVisible() {}, onResultClick() {},
    }));
    assert(html.includes('href="https://example.com/'), name);
    let depth = 0;
    for (const match of html.matchAll(/<a\b[^>]*>|<\/a>/g)) {
      depth += match[0].startsWith("</") ? -1 : 1;
      assert(depth >= 0 && depth <= 1, `${name}: nested anchors`);
    }
    assert.equal(depth, 0);
    if (name === "HomePostSummary") assert(html.includes("line-clamp-5"));
    if (name === "SearchComments") assert(html.includes("line-clamp-3"));
    if (name === "SearchPosts") assert(html.includes("line-clamp-5"));
  }
});
