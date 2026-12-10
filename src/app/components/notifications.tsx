"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Bell } from "lucide-react";
import { formatAppDate } from "@/lib/date-time";

type NotificationContextValue = {
  client: SupabaseClient;
  userId: string;
  unread: number | null;
  refresh: () => Promise<void>;
};
const NotificationContext = createContext<NotificationContextValue | null>(null);

export function useNotifications() {
  const context = useContext(NotificationContext);
  if (!context) throw new Error("NotificationProvider is required");
  return context;
}

export function NotificationProvider({ client, userId, children }: {
  client: SupabaseClient; userId: string; children: ReactNode;
}) {
  const [unread, setUnread] = useState<number | null>(null);
  const refresh = useCallback(async () => {
    const { data, error } = await client.rpc("get_unread_notification_count");
    setUnread(error ? null : Number(data));
  }, [client]);
  useEffect(() => {
    void Promise.resolve().then(refresh);
    const onVisible = () => { if (document.visibilityState === "visible") void refresh(); };
    const timer = window.setInterval(onVisible, 45000);
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);
  return <NotificationContext.Provider value={{ client, userId, unread, refresh }}>{children}</NotificationContext.Provider>;
}

export function NotificationBell({ compact = false, close }: { compact?: boolean; close?: () => void }) {
  const { unread } = useNotifications();
  const pathname = usePathname();
  const active = pathname?.startsWith("/notifications");
  return <Link href="/notifications" onClick={close} aria-current={active ? "page" : undefined} aria-label={unread === null ? "通知" : `通知 未読${unread}件`} className={`sb-notification-link inline-flex items-center gap-2 rounded-xl text-sm ${compact ? "justify-self-end p-2" : "w-full px-3 py-2.5"} ${active ? "bg-[#eef1ff] font-semibold text-[#3460fb]" : "text-[#537064] hover:bg-[#f4f7f5]"}`}>
    <Bell aria-hidden="true" size={compact ? 23 : 18} />{!compact && <span>通知</span>}
    {unread !== null && unread > 0 && (compact
      ? <span aria-hidden="true" className="sb-notification-dot" />
      : <span className="rounded-full bg-[#3460fb] px-1.5 py-0.5 text-xs font-semibold text-white">{unread > 99 ? "99+" : unread}</span>)}
  </Link>;
}

type FollowKind = "topic" | "tag";
async function changeSubscription(client: SupabaseClient, userId: string, kind: FollowKind, id: string, following: boolean) {
  const table = kind === "topic" ? "topic_subscriptions" : "tag_subscriptions";
  const column = kind === "topic" ? "topic_id" : "tag_id";
  const result = following
    ? await client.from(table).insert({ user_id: userId, [column]: id })
    : await client.from(table).delete().eq("user_id", userId).eq(column, id);
  if (result.error && !(following && result.error.code === "23505")) throw result.error;
}

export function FollowButton({ kind, targetId, available }: { kind: FollowKind; targetId: string; available: boolean }) {
  const { client, userId } = useNotifications();
  const [following, setFollowing] = useState(false);
  const [allEnabled, setAllEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    const table = kind === "topic" ? "topic_subscriptions" : "tag_subscriptions";
    const column = kind === "topic" ? "topic_id" : "tag_id";
    const [result, prefs] = await Promise.all([
      client.from(table).select(column).eq("user_id", userId).eq(column, targetId).maybeSingle(),
      client.from("notification_preferences").select("notify_all_topics,notify_all_tags").eq("user_id", userId).maybeSingle(),
    ]);
    setError(result.error || prefs.error ? "通知設定を読み込めませんでした。" : "");
    if (!result.error) setFollowing(Boolean(result.data));
    if (!prefs.error) setAllEnabled(Boolean(kind === "topic" ? prefs.data?.notify_all_topics : prefs.data?.notify_all_tags));
    setLoading(false);
  }, [client, userId, kind, targetId]);
  useEffect(() => { void Promise.resolve().then(load); }, [load]);
  async function toggle() {
    if (busy || loading || error || allEnabled) return;
    setBusy(true);
    try {
      await changeSubscription(client, userId, kind, targetId, !following);
      setFollowing(!following);
    } catch {
      setError("通知設定を変更できませんでした。");
    } finally { setBusy(false); }
  }
  return <div className="my-3 text-sm">
    <button type="button" aria-pressed={allEnabled || following} disabled={loading || busy || Boolean(error) || allEnabled || (!available && !following)} onClick={() => void toggle()} className="inline-flex items-center gap-2 rounded-full border border-[#cbd9d0] bg-white px-3 py-2 text-[#537064] disabled:opacity-50"><Bell aria-hidden="true" size={16} />{loading ? "読み込み中…" : allEnabled ? "すべて通知中" : following ? "通知解除" : "通知する"}</button>
    {allEnabled && <Link href="/notifications/settings" className="ml-3 text-[#3460fb] underline">通知設定</Link>}
    {error && <p role="alert" className="mt-2 text-red-700">{error}<button type="button" className="ml-2 underline" onClick={() => void load()}>再読み込み</button></p>}
  </div>;
}

type AppNotification = {
  id: string; kind: "post" | "comment" | "reply" | "importance" | "broadcast"; created_at: string; read_at: string | null;
  excerpt: string | null; target_url: string | null; context_name?: string | null;
};
const labels = {
  post: "新しい投稿があります",
  importance: "投稿が重要に設定されました",
  broadcast: "全員通知",
  comment: "自分の投稿にコメントが届きました",
  reply: "自分のコメントに返信が届きました",
};

export function NotificationList({ admin = false }: { admin?: boolean }) {
  const { client, refresh } = useNotifications();
  const router = useRouter();
  const [items, setItems] = useState<AppNotification[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const fetchPage = useCallback(async (before?: AppNotification) => {
    setBusy(true);
    setError("");
    const { data, error } = await client.rpc("list_notifications", {
      p_before: before?.created_at ?? null, p_before_id: before?.id ?? null, p_limit: 30,
    });
    if (error) setError("通知を読み込めませんでした。");
    else {
      const rows = data as AppNotification[];
      setItems((previous) => before ? Array.from(new Map([...previous, ...rows].map((row) => [row.id, row])).values()) : rows);
      setMore(rows.length === 30);
      setLoaded(true);
      void refresh();
    }
    setBusy(false);
  }, [client, refresh]);
  useEffect(() => { void Promise.resolve().then(() => fetchPage()); }, [fetchPage]);
  async function markRead(item: AppNotification) {
    if (item.read_at) return;
    const { error } = await client.rpc("mark_notification_read", { p_notification_id: item.id });
    if (error) setError("既読への更新に失敗しました。");
    else {
      setItems((previous) => previous.map((row) => row.id === item.id ? { ...row, read_at: new Date().toISOString() } : row));
      await refresh();
    }
  }
  async function open(item: AppNotification) {
    await markRead(item);
    if (item.target_url) router.push(item.target_url);
  }
  return <section className="mx-auto max-w-3xl">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-3xl font-bold">通知</h1>
      <div className="flex flex-wrap items-center gap-4 text-sm text-[#3460fb]"><button type="button" disabled={busy} onClick={() => void fetchPage()}>更新</button><Link href="/notifications/settings">通知設定</Link>{admin && <Link href="/admin/notifications">全員通知を作成</Link>}</div>
    </div>
    {error && <p role="alert" className="mt-4 text-sm text-red-700">{error}</p>}
    {!loaded && busy && <p className="mt-5 text-sm text-[#537064]">読み込み中…</p>}
    {loaded && !items.length && <p className="mt-5 text-sm text-[#537064]">通知はまだありません。</p>}
    <div className="mt-5 space-y-3">{items.map((item) => <article key={item.id} className={`min-w-0 rounded-2xl border p-4 ${item.read_at ? "border-[#dce5df] bg-white" : "border-[#b9c7ff] bg-[#f5f7ff]"}`}>
      <div className="mb-2 flex flex-wrap justify-between gap-2 text-xs text-[#71847b]">
        <span>{item.read_at ? "既読" : "未読"}</span>
        <time dateTime={item.created_at}>{formatAppDate(item.created_at, { timeZone: "Asia/Tokyo" })}</time>
      </div>
      {item.target_url ? <Link href={item.target_url} onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) { void markRead(item); return; }
        event.preventDefault();
        void open(item);
      }} onAuxClick={() => void markRead(item)} className="block rounded-lg [overflow-wrap:anywhere] hover:underline">
        {item.kind === "broadcast" && <p className="mb-1 text-xs text-[#537064]">全員通知</p>}
        <p className="text-sm font-semibold">{item.kind === "broadcast" ? item.context_name ?? labels.broadcast : item.kind === "post" && item.context_name ? `「${item.context_name}」に新しい投稿があります` : labels[item.kind]}</p>
        {item.excerpt && <p className={`mt-2 whitespace-pre-wrap text-sm leading-6 text-[#537064] ${(item.kind === "post" || item.kind === "importance") ? "line-clamp-2" : "line-clamp-3"}`}>{item.excerpt}</p>}
      </Link> : <p className="text-sm text-[#71847b]">この通知の内容は現在表示できません。</p>}
      {!item.read_at && <button type="button" className="mt-3 text-sm text-[#3460fb]" onClick={() => void markRead(item)}>既読にする</button>}
    </article>)}</div>
    {more && <button type="button" disabled={busy} className="mt-5 rounded-xl border border-[#cbd9d0] bg-white px-4 py-2 text-sm" onClick={() => void fetchPage(items.at(-1))}>{busy ? "読み込み中…" : "もっと見る"}</button>}
  </section>;
}

type FollowTarget = { id: string; name: string; available: boolean };
type Preferences = { comments_enabled: boolean; replies_enabled: boolean; important_notices_enabled: boolean; notify_all_topics: boolean; notify_all_tags: boolean };
const defaultPreferences: Preferences = { comments_enabled: true, replies_enabled: true, important_notices_enabled: true, notify_all_topics: false, notify_all_tags: false };
export function NotificationSettings() {
  const { client, userId } = useNotifications();
  const [preferences, setPreferences] = useState<Preferences>(defaultPreferences);
  const [targets, setTargets] = useState<{ topic: FollowTarget[]; tag: FollowTarget[] }>({ topic: [], tag: [] });
  const [subscriptions, setSubscriptions] = useState<{ topic: string[]; tag: string[] }>({ topic: [], tag: [] });
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    setError("");
    const [prefs, topics, tags, topicSubs, tagSubs] = await Promise.all([
      client.from("notification_preferences").select("comments_enabled,replies_enabled,important_notices_enabled,notify_all_topics,notify_all_tags").eq("user_id", userId).maybeSingle(),
      client.from("topics").select("id,title").is("deleted_at", null).order("title"),
      client.from("tags").select("id,name").eq("is_active", true).order("name"),
      client.from("topic_subscriptions").select("topic_id").eq("user_id", userId),
      client.from("tag_subscriptions").select("tag_id").eq("user_id", userId),
    ]);
    if ([prefs, topics, tags, topicSubs, tagSubs].some((result) => result.error)) {
      setError("通知設定を読み込めませんでした。"); return;
    }
    const topicIds = (topicSubs.data ?? []).map((row) => row.topic_id as string);
    const tagIds = (tagSubs.data ?? []).map((row) => row.tag_id as string);
    function merge(rows: { id: string; name: string }[], followed: string[]) {
      const existing = new Set(rows.map((row) => row.id));
      return [...rows.map((row) => ({ ...row, available: true })), ...followed.filter((id) => !existing.has(id)).map((id) => ({ id, name: "現在利用できない項目", available: false }))];
    }
    setTargets({
      topic: merge((topics.data ?? []).map((row) => ({ id: row.id, name: row.title })), topicIds),
      tag: merge(tags.data ?? [], tagIds),
    });
    setSubscriptions({ topic: topicIds, tag: tagIds });
    setPreferences(prefs.data ?? defaultPreferences);
    setLoaded(true);
  }, [client, userId]);
  useEffect(() => { void Promise.resolve().then(load); }, [load]);
  async function savePreference(key: keyof Preferences, enabled: boolean) {
    if (busy) return;
    setBusy(true);
    setError("");
    const next = { ...preferences, [key]: enabled };
    const globalSetting = key === "notify_all_topics" || key === "notify_all_tags";
    const { error } = key === "important_notices_enabled"
      ? await client.rpc("set_important_notice_preference", { p_enabled: enabled })
      : globalSetting
      ? await client.rpc("set_notification_global_preferences", { p_topics: key === "notify_all_topics" ? enabled : null, p_tags: key === "notify_all_tags" ? enabled : null })
      : await client.rpc("set_notification_preferences", { p_comments: key === "comments_enabled" ? enabled : null, p_replies: key === "replies_enabled" ? enabled : null });
    if (error) setError("通知設定を保存できませんでした。");
    else setPreferences(next);
    setBusy(false);
  }
  async function toggle(kind: FollowKind, id: string, enabled: boolean) {
    if (busy || (kind === "topic" ? preferences.notify_all_topics : preferences.notify_all_tags)) return;
    setBusy(true);
    setError("");
    try {
      await changeSubscription(client, userId, kind, id, enabled);
      setSubscriptions((previous) => ({ ...previous, [kind]: enabled ? [...previous[kind], id] : previous[kind].filter((value) => value !== id) }));
    } catch { setError("通知設定を保存できませんでした。"); }
    finally { setBusy(false); }
  }
  return <section className="mx-auto max-w-3xl">
    <Link href="/notifications" className="text-sm text-[#3460fb]">通知一覧へ</Link>
    <h1 className="mt-3 text-3xl font-bold">通知設定</h1>
    {error && <p role="alert" className="mt-4 text-sm text-red-700">{error}<button type="button" className="ml-2 underline" onClick={() => void load()}>再読み込み</button></p>}
    {!loaded && !error && <p className="mt-5 text-sm text-[#537064]">読み込み中…</p>}
    {loaded && <div className="mt-5 space-y-6">
      <fieldset disabled={busy} className="space-y-3 rounded-2xl border border-[#dce5df] bg-white p-4">
        <legend className="text-lg font-semibold">基本通知</legend>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={preferences.comments_enabled} onChange={(event) => void savePreference("comments_enabled", event.target.checked)} />自分の投稿へのコメント</label>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={preferences.replies_enabled} onChange={(event) => void savePreference("replies_enabled", event.target.checked)} />自分のコメントへの返信</label>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={preferences.important_notices_enabled} onChange={(event) => void savePreference("important_notices_enabled", event.target.checked)} />重要なお知らせ</label>
      </fieldset>
      {(["topic", "tag"] as const).map((kind) => <fieldset key={kind} disabled={busy} className="min-w-0 space-y-3 rounded-2xl border border-[#dce5df] bg-white p-4">
        <legend className="text-lg font-semibold">{kind === "topic" ? "トピック" : "タグ"}の新着通知</legend>
        <label className="flex items-center gap-2 text-sm font-semibold">
          <input type="checkbox" role="switch" checked={kind === "topic" ? preferences.notify_all_topics : preferences.notify_all_tags} onChange={(event) => void savePreference(kind === "topic" ? "notify_all_topics" : "notify_all_tags", event.target.checked)} />
          {kind === "topic" ? "トピックをすべて通知" : "タグをすべて通知"}
        </label>
        <fieldset disabled={kind === "topic" ? preferences.notify_all_topics : preferences.notify_all_tags} className="space-y-3 disabled:opacity-50">
        <legend className="mb-2 text-sm text-[#537064]">個別の通知設定</legend>
        {targets[kind].map((target) => <label key={target.id} className="flex items-start gap-2 text-sm [overflow-wrap:anywhere]">
          <input type="checkbox" className="mt-1 shrink-0" checked={subscriptions[kind].includes(target.id)} disabled={!target.available && !subscriptions[kind].includes(target.id)} onChange={(event) => void toggle(kind, target.id, event.target.checked)} />{target.name}
        </label>)}
        {!targets[kind].length && <p className="text-sm text-[#537064]">設定できる項目はありません。</p>}
        </fieldset>
      </fieldset>)}
    </div>}
  </section>;
}
