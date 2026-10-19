"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { EyeOff } from "lucide-react";
import ContentActionsMenu, { type ContentAction } from "./content-actions-menu";
import LinkedText from "./linked-text";

type ReplyUser = { id: string; role: "user" | "member" | "admin" };
export type Reply = {
  id: string; comment_id: string; author_id: string | null; body: string | null;
  created_at: string; updated_at: string | null; is_deleted: boolean; is_hidden: boolean;
  profiles: { display_name: string } | null;
};
type ParentComment = { id: string; is_deleted?: boolean; is_hidden?: boolean };
type Actions = { edit: () => void; remove: () => void; moderate: () => void; copy: () => void };

export function replyActions(reply: Reply, user: ReplyUser, parentInactive: boolean, parentHidden: boolean, actions: Actions): ContentAction[] {
  const admin = user.role === "admin";
  const moderator = admin || user.role === "member";
  const owner = reply.author_id === user.id;
  const items: ContentAction[] = [];
  if (!parentInactive && !parentHidden && !reply.is_deleted && !reply.is_hidden && (owner || admin)) items.push({ label: "編集", run: actions.edit });
  items.push({ label: "リンクをコピー", run: actions.copy });
  if (!parentInactive && !reply.is_deleted && moderator) items.push({ label: reply.is_hidden ? "運営非表示を解除" : "運営非表示にする", run: actions.moderate, separator: true });
  if (!parentInactive && !reply.is_deleted && (owner || admin)) items.push({ label: "削除", run: actions.remove, destructive: true, separator: !moderator });
  return items;
}

type ReplyContextValue = {
  replies: Reply[]; user: ReplyUser; postId: string; busy: boolean; parentInactive: boolean;
  mutate: (name: string, args: Record<string, unknown>) => Promise<boolean>;
  copy: (id: string) => void;
  formatDate: (value: string) => string;
  status: (deleted: boolean, hidden: boolean) => ReactNode;
};
const ReplyContext = createContext<ReplyContextValue | null>(null);

export function ReplyProvider({ client, user, postId, parentInactive, ready, onChange, formatDate, status, children }: {
  client: SupabaseClient; user: ReplyUser; postId: string; parentInactive: boolean; ready: boolean;
  onChange: () => Promise<void>; formatDate: (value: string) => string;
  status: (deleted: boolean, hidden: boolean) => ReactNode; children: ReactNode;
}) {
  const [replies, setReplies] = useState<Reply[]>([]);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const lock = useRef(false);
  const request = useRef({ version: 0 });
  const handledAnchor = useRef("");
  const load = useCallback(async () => {
    const version = ++request.current.version;
    const { data, error } = await client.rpc("get_post_replies_for_display", { p_post_id: postId });
    if (version !== request.current.version) return;
    if (error) throw error;
    setReplies((data ?? []) as Reply[]);
  }, [client, postId]);
  useEffect(() => {
    let active = true;
    const pending = request.current;
    void Promise.resolve().then(async () => {
      if (!active) return;
      setLoading(true);
      try { await load(); }
      catch { if (active) setError("返信を読み込めませんでした。移行SQLの適用状況と接続を確認してください。"); }
      finally { if (active) setLoading(false); }
    });
    return () => { active = false; pending.version++; };
  }, [load]);
  useEffect(() => {
    if (!ready || loading) return;
    const scroll = () => {
      const hash = window.location.hash.slice(1);
      if (!/^reply-[0-9a-f-]+$/i.test(hash) || handledAnchor.current === hash) return;
      const target = document.getElementById(hash);
      if (target) { target.scrollIntoView({ block: "start" }); handledAnchor.current = hash; }
    };
    const frame = window.requestAnimationFrame(scroll);
    window.addEventListener("hashchange", scroll);
    return () => { window.cancelAnimationFrame(frame); window.removeEventListener("hashchange", scroll); };
  }, [ready, loading, replies]);

  async function mutate(name: string, args: Record<string, unknown>) {
    if (lock.current) return false;
    lock.current = true; setBusy(true); setError(null);
    let saved = false;
    try {
      const { error } = await client.rpc(name, args);
      if (error) throw error;
      saved = true;
      await Promise.all([load(), onChange()]);
      return true;
    } catch {
      setError(saved ? "変更は保存されましたが、表示の更新に失敗しました。再読み込みしてください。" : "返信の操作に失敗しました。入力内容と権限を確認し、もう一度お試しください。");
      return saved;
    } finally { lock.current = false; setBusy(false); }
  }
  async function copy(id: string) {
    try { await navigator.clipboard.writeText(new URL(`/posts/${postId}#reply-${id}`, window.location.origin).href); }
    catch { setError("返信へのリンクをコピーできませんでした。"); }
  }
  return <ReplyContext.Provider value={{ replies, user, postId, busy: busy || loading, parentInactive, mutate, copy, formatDate, status }}>
    {loading && <p role="status" className="mb-3 text-sm text-[#537064]">返信を読み込み中…</p>}
    {error && <p role="alert" className="mb-3 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>}
    {children}
  </ReplyContext.Provider>;
}

function ReplyForm({ initial = "", submit, cancel, busy, label }: { initial?: string; submit: (body: string) => Promise<boolean>; cancel: () => void; busy: boolean; label: string }) {
  const [body, setBody] = useState(initial);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!body.trim() || busy) return;
    if (await submit(body.trim())) { setBody(""); cancel(); }
  }
  return <form data-no-post-navigation className="mt-3 min-w-0 space-y-2" onSubmit={save}>
    <label className="block text-xs font-semibold">{label}<textarea value={body} onChange={(event) => setBody(event.target.value)} required maxLength={2000} rows={3} disabled={busy} className="mt-1 block w-full min-w-0 max-w-full rounded-xl border border-[#cbd9d0] bg-white p-3 text-sm" /></label>
    <div className="flex flex-wrap gap-2"><button type="submit" disabled={busy || !body.trim()} className="rounded-full bg-[#3460fb] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{initial ? "保存" : "投稿"}</button><button type="button" disabled={busy} onClick={cancel} className="rounded-full border border-[#cbd9d0] px-4 py-2 text-sm">キャンセル</button></div>
  </form>;
}

export function ReplyCard({ reply, context, parentInactive, parentHidden }: { reply: Reply; context: ReplyContextValue; parentInactive: boolean; parentHidden: boolean }) {
  const [editing, setEditing] = useState(false);
  const admin = context.user.role === "admin";
  const moderator = admin || context.user.role === "member";
  if (reply.is_deleted && !admin) return null;
  if (reply.is_hidden && !moderator) return <div id={`reply-${reply.id}`} className="scroll-mt-6 rounded-xl border border-[#cbd2cf] bg-[#edf0ef] p-3 text-sm text-[#66756f]"><div className="flex items-center gap-2"><EyeOff size={16} aria-hidden="true" /><p>この返信は運営者により非表示になっています。</p></div></div>;
  const actions = replyActions(reply, context.user, parentInactive, parentHidden, {
    edit: () => setEditing(true), copy: () => context.copy(reply.id),
    remove: () => { if (window.confirm("この返信を削除します。")) void context.mutate("soft_delete_reply", { p_reply_id: reply.id }); },
    moderate: () => {
      const reason = reply.is_hidden ? "" : window.prompt("非表示の内部理由（任意）", "");
      if (reason !== null) void context.mutate(reply.is_hidden ? "clear_reply_hidden" : "set_reply_hidden", { p_reply_id: reply.id, ...(!reply.is_hidden ? { p_reason: reason } : {}) });
    },
  });
  return <div id={`reply-${reply.id}`} data-no-post-navigation className={`min-w-0 scroll-mt-6 rounded-xl border p-3 text-sm ${reply.is_deleted || reply.is_hidden ? "border-[#cbd2cf] bg-[#edf0ef]" : "border-[#e4ebe6] bg-white"}`}>
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-2"><span className="font-semibold [overflow-wrap:anywhere]">{reply.profiles?.display_name ?? "メンバー"}</span>{context.status(reply.is_deleted, reply.is_hidden)}</div>
      <div className="flex items-center gap-1"><div className="text-right text-xs text-[#71847b]"><time className="block">{context.formatDate(reply.created_at)}</time>{reply.updated_at && <time className="mt-0.5 block text-[11px]">編集済み {context.formatDate(reply.updated_at)}</time>}</div><ContentActionsMenu label="返信の操作" items={actions} busy={context.busy} /></div>
    </div>
    {reply.is_deleted && <p className="mt-1 text-xs text-[#66756f]">削除済みの返信（管理者確認用）</p>}
    {editing && !parentInactive && !parentHidden && !reply.is_deleted && !reply.is_hidden
      ? <ReplyForm initial={reply.body ?? ""} label="返信を編集" busy={context.busy} cancel={() => setEditing(false)} submit={(body) => context.mutate("update_reply_with_revision", { p_reply_id: reply.id, p_body: body })} />
      : <p className="mt-1 leading-6"><LinkedText text={reply.body ?? ""} /></p>}
  </div>;
}

// No context on Topic/list/search pages: Reply bodies and forms exist only in Post detail.
export function ReplyThread({ comment }: { comment: ParentComment }) {
  const context = useContext(ReplyContext);
  const [writing, setWriting] = useState(false);
  if (!context || (comment.is_deleted && context.user.role !== "admin")) return null;
  const parentInactive = Boolean(context.parentInactive || comment.is_deleted);
  const replies = context.replies.filter((reply) => reply.comment_id === comment.id);
  const writable = !parentInactive && !comment.is_hidden;
  return <div data-no-post-navigation className="min-w-0">
    {writable && <button type="button" disabled={context.busy} onClick={() => setWriting((value) => !value)} className="mt-2 rounded-full border border-[#cbd9d0] px-3 py-1.5 text-xs font-semibold text-[#3460fb] disabled:opacity-50">返信</button>}
    {writing && writable && <ReplyForm label="このコメントに返信" busy={context.busy} cancel={() => setWriting(false)} submit={(body) => context.mutate("create_reply", { p_comment_id: comment.id, p_body: body })} />}
    {replies.length > 0 && <div className="mt-3 ml-2 min-w-0 space-y-2 border-l border-[#cbd9d0] pl-2 sm:ml-3 sm:pl-3">{replies.map((reply) => <ReplyCard key={reply.id} reply={reply} context={context} parentInactive={parentInactive} parentHidden={Boolean(comment.is_hidden)} />)}</div>}
  </div>;
}
