"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import LinkedText from "./linked-text";
import { useNotifications } from "./notifications";

type SentBroadcast = { id: string; sent_at: string; recipient_count: number | string };
type Broadcast = SentBroadcast & { title: string; body: string };
type Draft = { requestId: string; title: string; body: string; attempted: boolean; result?: SentBroadcast };
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
function formatDate(value: string) {
  return new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}

function BroadcastContent({ title, body }: { title: string; body: string }) {
  return <div className="min-w-0 rounded-2xl border border-[#dce5df] bg-white p-5">
    <h2 className="whitespace-pre-wrap text-lg font-semibold [overflow-wrap:anywhere]">{title}</h2>
    <p className="mt-4 whitespace-pre-wrap leading-7 [overflow-wrap:anywhere]"><LinkedText text={body} /></p>
  </div>;
}

export function AdminBroadcasts() {
  const { client, userId, refresh } = useNotifications();
  const storageKey = `shareboard:broadcast-draft:${userId}`;
  const [ready, setReady] = useState(false);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [historyError, setHistoryError] = useState("");
  const [history, setHistory] = useState<Broadcast[]>([]);
  const [more, setMore] = useState(false);
  const [historyBusy, setHistoryBusy] = useState(false);
  const sending = useRef(false);
  const historyLoading = useRef(false);

  const loadHistory = useCallback(async (before?: Broadcast) => {
    if (historyLoading.current) return;
    historyLoading.current = true;
    setHistoryBusy(true);
    setHistoryError("");
    try {
      let query = client.from("broadcast_messages").select("id,title,body,sent_at,recipient_count").order("sent_at", { ascending: false }).order("id", { ascending: false }).limit(20);
      if (before) query = query.or(`sent_at.lt.${before.sent_at},and(sent_at.eq.${before.sent_at},id.lt.${before.id})`);
      const { data, error } = await query;
      if (error) throw error;
      const rows = data as Broadcast[];
      setHistory((previous) => before ? Array.from(new Map([...previous, ...rows].map((row) => [row.id, row])).values()) : rows);
      setMore(rows.length === 20);
    } catch {
      setHistoryError("送信履歴を読み込めませんでした。");
    } finally {
      historyLoading.current = false;
      setHistoryBusy(false);
    }
  }, [client]);

  useEffect(() => {
    void Promise.resolve().then(() => {
      try {
        const saved = sessionStorage.getItem(storageKey);
        if (saved) {
          const value = JSON.parse(saved) as Partial<Draft>;
          if (typeof value.requestId === "string" && uuid.test(value.requestId)
            && typeof value.title === "string" && value.title.length > 0 && value.title.length <= 120
            && typeof value.body === "string" && value.body.length > 0 && value.body.length <= 10000) {
            // Reconfirm status with the same request ID after a reload.
            setDraft({ requestId: value.requestId, title: value.title, body: value.body, attempted: true });
            setTitle(value.title);
            setBody(value.body);
          } else {
            sessionStorage.removeItem(storageKey);
          }
        }
      } catch {
        setError("送信情報を読み込めませんでした。ブラウザーの保存設定を確認してください。");
      }
      setReady(true);
      void loadHistory();
    });
  }, [storageKey, loadHistory]);

  function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || busy || !title.trim() || !body.trim()) return;
    setError("");
    setDraft({ requestId: crypto.randomUUID(), title: title.trim(), body: body.trim(), attempted: false });
  }

  async function send() {
    if (!draft || draft.result || sending.current) return;
    sending.current = true;
    setBusy(true);
    setError("");
    const pending: Draft = { ...draft, attempted: true };
    try {
      // Persist before dispatch so reload/retry uses the same immutable request.
      sessionStorage.setItem(storageKey, JSON.stringify(pending));
      setDraft(pending);
      const { data, error } = await client.rpc("send_broadcast", { p_request_id: pending.requestId, p_title: pending.title, p_body: pending.body });
      if (error) throw error;
      const result = (data as SentBroadcast[] | null)?.[0];
      if (!result) throw new Error("missing result");
      setDraft({ ...pending, result });
      // Keep the request after success too. Explicitly starting a new draft clears it.
      void refresh();
      await loadHistory();
    } catch {
      setError("送信結果を確認できませんでした。同じ内容で再試行してください。再試行で重複送信されることはありません。");
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  function startNew() {
    if (busy || !draft?.result) return;
    try {
      sessionStorage.removeItem(storageKey);
      setDraft(null);
      setTitle("");
      setBody("");
      setError("");
    } catch {
      setError("送信情報を消去できませんでした。ブラウザーの保存設定を確認してください。");
    }
  }

  return <section className="mx-auto min-w-0 max-w-3xl">
    <Link href="/notifications" className="text-sm text-[#3460fb]">通知一覧へ</Link>
    <h1 className="mt-3 text-3xl font-bold">全員通知</h1>
    <p className="mt-3 text-sm leading-6 text-[#537064]">送信時点で登録されている全利用者に、アプリ内通知を送信します。個別の通知設定にかかわらず届きます。</p>
    {error && <p role="alert" className="mt-4 text-sm text-red-700">{error}</p>}
    {!draft ? <form className="mt-5 space-y-4" onSubmit={preview}>
      <label className="block text-sm font-semibold">タイトル<input required maxLength={120} value={title} disabled={!ready || busy} onChange={(event) => setTitle(event.target.value)} className="mt-2 block w-full rounded-xl border border-[#cbd9d0] bg-white p-3 text-base font-normal" /></label>
      <label className="block text-sm font-semibold">本文<textarea required rows={8} maxLength={10000} value={body} disabled={!ready || busy} onChange={(event) => setBody(event.target.value)} className="mt-2 block w-full rounded-xl border border-[#cbd9d0] bg-white p-3 text-base font-normal" /></label>
      <button disabled={!ready || busy || !title.trim() || !body.trim()} className="rounded-xl bg-[#3460fb] px-4 py-3 text-sm font-semibold text-white disabled:opacity-50">プレビュー・確認へ</button>
    </form> : <div className="mt-5 space-y-4">
      <h2 className="text-lg font-semibold">{draft.result ? "送信完了" : "送信内容の確認"}</h2>
      <BroadcastContent title={draft.title} body={draft.body} />
      {draft.result ? <div className="space-y-3 text-sm">
        <p role="status">{Number(draft.result.recipient_count).toLocaleString("ja-JP")}人へ送信しました。</p>
        <Link className="inline-block text-[#3460fb] underline" href={`/notifications/broadcasts/${draft.result.id}`}>通知を確認</Link>
        <div><button type="button" onClick={startNew} className="rounded-xl border border-[#cbd9d0] bg-white px-4 py-2">新しい通知を作成</button></div>
      </div> : <>
        <p className="text-sm text-[#537064]">{draft.attempted ? "送信済みの場合はその結果を確認します。同じ送信を再実行しても通知は増えません。" : "この内容を全利用者に送信します。タイトルと本文を確認してください。"}</p>
        <div className="flex flex-wrap gap-3">
          {!draft.attempted && <button type="button" disabled={busy} onClick={() => setDraft(null)} className="rounded-xl border border-[#cbd9d0] bg-white px-4 py-3 text-sm">編集に戻る</button>}
          <button type="button" disabled={busy} onClick={() => void send()} className="rounded-xl bg-[#3460fb] px-4 py-3 text-sm font-semibold text-white disabled:opacity-50">{busy ? "送信結果を確認中…" : draft.attempted ? "同じ内容で再試行・確認" : "この内容で全員に送信"}</button>
        </div>
      </>}
    </div>}
    <section className="mt-10">
      <div className="mb-4 flex items-center justify-between gap-3"><h2 className="text-xl font-bold">送信履歴</h2><button type="button" disabled={historyBusy} onClick={() => void loadHistory()} className="text-sm text-[#3460fb]">更新</button></div>
      {historyError && <p role="alert" className="mb-3 text-sm text-red-700">{historyError}</p>}
      {ready && !historyBusy && !historyError && !history.length && <p className="text-sm text-[#537064]">送信履歴はありません。</p>}
      <div className="space-y-3">{history.map((item) => <details key={item.id} className="min-w-0 rounded-xl border border-[#dce5df] bg-white p-4">
        <summary className="cursor-pointer [overflow-wrap:anywhere]"><span className="font-semibold">{item.title}</span><span className="mt-2 block text-xs text-[#71847b]">{formatDate(item.sent_at)} · {Number(item.recipient_count).toLocaleString("ja-JP")}人</span></summary>
        <p className="mt-4 whitespace-pre-wrap text-sm leading-6 [overflow-wrap:anywhere]"><LinkedText text={item.body} /></p>
      </details>)}</div>
      {more && <button type="button" disabled={historyBusy} className="mt-4 rounded-xl border border-[#cbd9d0] bg-white px-4 py-2 text-sm" onClick={() => void loadHistory(history.at(-1))}>もっと見る</button>}
    </section>
  </section>;
}

export function BroadcastDetail({ broadcastId }: { broadcastId: string }) {
  const { client, userId, refresh } = useNotifications();
  const [broadcast, setBroadcast] = useState<Broadcast | null>(null);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const result = await client.from("broadcast_messages").select("id,title,body,sent_at,recipient_count").eq("id", broadcastId).maybeSingle();
      if (cancelled) return;
      if (result.error || !result.data) {
        setError("この通知は表示できません。");
      } else {
        setBroadcast(result.data);
        const receipt = await client.from("notifications").select("id,read_at").eq("user_id", userId).eq("broadcast_id", broadcastId).maybeSingle();
        if (receipt.data && !receipt.data.read_at) {
          const { error } = await client.rpc("mark_notification_read", { p_notification_id: receipt.data.id });
          if (!error) void refresh();
        }
      }
      setLoaded(true);
    })();
    return () => { cancelled = true; };
  }, [client, userId, broadcastId, refresh]);
  return <section className="mx-auto min-w-0 max-w-3xl">
    <Link href="/notifications" className="text-sm text-[#3460fb]">通知一覧へ</Link>
    <h1 className="mt-3 text-3xl font-bold">全員通知</h1>
    {error && <p role="alert" className="mt-4 text-sm text-red-700">{error}</p>}
    {!loaded && <p className="mt-4 text-sm text-[#537064]">読み込み中…</p>}
    {broadcast && <div className="mt-5"><time className="mb-3 block text-sm text-[#71847b]" dateTime={broadcast.sent_at}>{formatDate(broadcast.sent_at)} 送信</time><BroadcastContent title={broadcast.title} body={broadcast.body} /></div>}
  </section>;
}
