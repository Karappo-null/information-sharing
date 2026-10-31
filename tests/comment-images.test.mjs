import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { createRequire } from "node:module";
import ts from "typescript";
import { renderToStaticMarkup } from "react-dom/server";

const require = createRequire(import.meta.url);
const read = (path) => fs.readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r/g, "");
const compile = (source) => ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
const exports = {};
let sequence = 0;
vm.runInNewContext(compile(read("../src/lib/comment-images.ts")), { exports, crypto: { randomUUID: () => String(++sequence) } });
function client({ failUpload = 0, failRpc = false } = {}) {
  const calls = [], uploads = [];
  return { calls, uploads, storage: { from(bucket) { assert.equal(bucket, "post-images"); return {
    upload: async (path, file, options) => { calls.push("upload"); uploads.push(path); assert.equal(options.contentType, "image/webp"); assert.equal(options.upsert, false); return { error: uploads.length === failUpload ? {} : null }; },
    remove: async (paths) => { calls.push(["remove", paths]); return { error: null }; },
  }; } }, rpc: async (name, args) => { calls.push([name, args]); return { error: failRpc ? { message: "error" } : null }; } };
}
test("Comment images upload optimized files, then atomically save body and owned paths", async () => {
  const db = client();
  await exports.createCommentWithImages(db, "user", "post", " 本文 ", [{}, {}]);
  assert.equal(db.calls[0], "upload"); assert.equal(db.calls[1], "upload");
  const [name, payload] = db.calls[2]; assert.equal(name, "create_comment_with_images");
  assert.equal(payload.p_body, "本文"); assert.equal(payload.p_post_id, "post");
  assert.equal(payload.p_storage_paths.length, 2);
  assert(payload.p_storage_paths.every((path) => path.startsWith("user/comments/") && path.endsWith(".webp")));
  assert(!("author_id" in payload));
});
test("Failed upload cleans only this attempt; uncertain RPC failure never deletes committed images", async () => {
  const upload = client({ failUpload: 2 });
  await assert.rejects(exports.createCommentWithImages(upload, "user", "post", "本文", [{}, {}]), /アップロード/);
  assert(!upload.calls.some((call) => Array.isArray(call) && call[0] === "create_comment_with_images"));
  const removed = upload.calls.find((call) => Array.isArray(call) && call[0] === "remove")[1];
  assert.equal(removed.length, 1); assert.equal(removed[0], upload.uploads[0]);
  const rpc = client({ failRpc: true });
  await assert.rejects(exports.createCommentWithImages(rpc, "user", "post", "本文", [{}]), /保存/);
  assert(!rpc.calls.some((call) => Array.isArray(call) && call[0] === "remove"));
});
test("Text-only comments still use the same save transaction without a Storage upload", async () => {
  const db = client(); await exports.createCommentWithImages(db, "user", "post", "本文", []);
  assert.equal(db.calls.length, 1); assert.equal(db.calls[0][1].p_storage_paths.length, 0);
});

const composerSource = read("../src/app/components/comment-composer.tsx");
function composerHarness() {
  const slots = []; let index = 0, count = 0;
  const effects = [], revoked = [], prepared = [], saved = [];
  const api = {};
  vm.runInNewContext(compile(composerSource), { exports: api, FormData: class { constructor(form) { this.form = form; } get(name) { return this.form[name]; } },
    URL: { createObjectURL: () => "blob:" + (++count), revokeObjectURL: (url) => revoked.push(url) },
    require: (name) => name === "react" ? {
      useState: (initial) => { const slot = index++; if (!(slot in slots)) slots[slot] = initial; return [slots[slot], (value) => { slots[slot] = typeof value === "function" ? value(slots[slot]) : value; }]; },
      useRef: (initial) => { const slot = index++; return slots[slot] ??= { current: initial }; },
      useEffect: (effect) => { if (!effects.length) effects.push(effect()); },
    } : name === "@/lib/image" ? { MAX_IMAGE_COUNT: 4, prepareImage: async (file) => { prepared.push(file); return { file }; } }
      : name === "@/lib/comment-images" ? { createCommentWithImages: async (...args) => saved.push(args) }
      : name === "./conversation-form" ? () => null : require(name),
  });
  return { saved, revoked, prepared, render(props = {}) { index = 0; return api.default({ client: {}, userId: "user", postId: "post", busy: false, onSaved: async () => {}, ...props }); }, unmount() { effects.forEach((cleanup) => cleanup?.()); } };
}
test("New Comment composer has photo input and no cancel, reuses converter and enforces four", async () => {
  const ui = composerHarness(); let tree = ui.render();
  assert.equal(tree.props.showCancel, false);
  let input = tree.props.attachments.props.children[0];
  assert.equal(input.props.accept, "image/*"); assert(input.props.multiple);
  await input.props.onChange({ currentTarget: { files: [1, 2, 3, 4], value: "x" } });
  assert.equal(ui.prepared.length, 4);
  tree = ui.render(); input = tree.props.attachments.props.children[0];
  await input.props.onChange({ currentTarget: { files: [5], value: "x" } });
  assert.equal(ui.prepared.length, 4);
  tree = ui.render();
  const preview = tree.props.attachments.props.children[2].props.children[0];
  preview.props.children[1].props.onClick();
  assert.equal(ui.revoked.length, 1);
  tree = ui.render();
  await tree.props.submit({ currentTarget: { body: "本文" } });
  assert.equal(ui.saved.length, 1); assert.equal(ui.saved[0][4].length, 3);
  assert.equal(ui.revoked.length, 4);
});
test("Saved Comment is not resubmitted when display refresh fails; draft is cleared", async () => {
  const ui = composerHarness();
  const tree = ui.render({ onSaved: async () => { throw new Error("network"); } });
  assert.equal(await tree.props.submit({ currentTarget: { body: "本文" } }), true);
  assert.equal(ui.saved.length, 1);
  ui.unmount();
});

test("Shared textarea inherits normal-size regular text, and new Comment can hide cancel", () => {
  const api = {};
  vm.runInNewContext(compile(read("../src/app/components/conversation-form.tsx")), { exports: api,
    require: (name) => name === "react" ? { useState: (value) => [value, () => {}], useRef: (value) => ({ current: value }) } : require(name),
  });
  const html = renderToStaticMarkup(api.default({ label: "コメントを書く", initial: "本文", busy: false, showCancel: false, submit: async () => true }));
  assert(!html.includes("キャンセル"));
  assert(html.includes('label class="block text-base font-normal"'));
  assert(/textarea[^>]*text-base font-normal/.test(html));
});
test("SQL limits images to owner uploads and active parents; metadata is RPC-only and hidden images protected", () => {
  const sql = read("../supabase/migrations/20261022_comment_images.sql");
  const schema = read("../supabase/schema.sql");
  const body = sql.slice(sql.indexOf("create table"), sql.lastIndexOf("commit;")).trim();
  assert(body.includes("create table public.comment_images"));
  assert(schema.includes("image_path text;"));
  assert(!schema.includes("p.topic_id is null"));
  assert(sql.includes("references public.comments(id) on delete cascade"));
  assert(sql.includes("cardinality(paths) > 4"));
  assert(sql.includes("o.owner_id = viewer::text"));
  assert(sql.includes("'/comments/%.webp'"));
  assert(sql.includes("auth.uid()"));
  assert(sql.includes("c.deleted_at is null"));
  assert(sql.includes("c.hidden_at is null or public.can_moderate()"));
  assert(sql.includes("p.deleted_at is null and p.hidden_at is null"));
  assert(sql.includes("t.deleted_at is null and t.hidden_at is null"));
  assert(sql.includes("security definer set search_path = public"));
  assert(sql.includes("revoke all on public.comment_images from public, anon, authenticated"));
  assert(!/grant (insert|update|delete|all)/i.test(sql));
  assert(!sql.includes("create table public.reply_images"));
});
test("Detail fetches comment metadata in a batch and uses existing lightbox; lists stay body-free", () => {
  const app = read("../src/app/components/shareboard-app.tsx");
  assert(app.includes('.from("comment_images").select("id,comment_id,storage_path").in("comment_id", commentIds)'));
  assert(app.includes("loadImageUrls([...(detailPost.post_images ?? []), ...commentImages])"));
  assert(app.includes("onOpen={onOpenLightbox}"));
  assert(app.includes('aria-label="コメント画像を拡大表示"'));
});
