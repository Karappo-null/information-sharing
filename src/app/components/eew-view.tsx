"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ArrowLeft, RefreshCw } from "lucide-react";

export type EewMessage = {
  id: string;
  source: string;
  event_id: string;
  serial: number | null;
  body: string;
  origin_at: string | null;
  announced_at: string;
  hypocenter: string | null;
  latitude: number | null;
  longitude: number | null;
  magnitude: number | string | null;
  depth_km: number | null;
  max_intensity: string | null;
  is_warning: boolean;
  is_final: boolean;
  is_cancelled: boolean;
  is_training: boolean;
  is_assumption: boolean;
  created_at: string;
};

const columns = "id,source,event_id,serial,body,origin_at,announced_at,hypocenter,latitude,longitude,magnitude,depth_km,max_intensity,is_warning,is_final,is_cancelled,is_training,is_assumption,created_at";

export async function fetchEewMessages(client: SupabaseClient, messageId?: string, signal?: AbortSignal): Promise<EewMessage[]> {
  if (messageId !== undefined && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(messageId)) return [];
  let query = client.from("eew_messages").select(columns);
  if (messageId !== undefined) query = query.eq("id", messageId);
  else query = query.order("announced_at", { ascending: false }).order("created_at", { ascending: false });
  if (signal) query = query.abortSignal(signal);
  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []) as EewMessage[];
}

export function formatEewDate(value: string | null): string {
  if (!value || Number.isNaN(Date.parse(value))) return "不明";
  const date = new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  });
  return date.format(new Date(value));
}

export function eewCardClass(message: EewMessage): string {
  if (message.is_training || message.is_assumption) return "border-[#cbd2cf] bg-white text-[#30463b]";
  if (message.is_cancelled) return "border-gray-300 bg-gray-100 text-gray-700";
  if (message.is_warning || message.is_final) return "border-red-300 bg-red-50 text-red-900";
  return "border-amber-300 bg-amber-50 text-amber-950";
}

export function EewStatus({ message }: { message: EewMessage }) {
  const labels = [
    message.is_training && "訓練",
    message.is_assumption && "想定",
    message.is_warning ? "警報" : "予報",
    message.serial !== null && `第${message.serial}報`,
    message.is_final && "最終報",
    message.is_cancelled && "キャンセル",
  ].filter(Boolean);
  return <div className="flex flex-wrap gap-2">{labels.map((label) => <span key={String(label)} className="rounded-md border border-current/25 px-2 py-1 text-xs font-semibold">{label}</span>)}</div>;
}

export function EewCard({ message }: { message: EewMessage }) {
  return <Link href={`/eew/${message.id}`} className={`block min-w-0 max-w-full rounded-2xl border p-5 transition hover:brightness-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3460fb] ${eewCardClass(message)}`}>
    <EewStatus message={message} />
    {(message.is_training || message.is_assumption) && <p className="mt-3 font-bold">{message.is_training && "訓練"}{message.is_training && message.is_assumption && "・"}{message.is_assumption && "想定"}電文です</p>}
    <p className="mt-3 text-sm font-bold"><time dateTime={message.announced_at}>{formatEewDate(message.announced_at)}</time> 発表（日本時間）</p>
    <p className="mt-3 line-clamp-4 whitespace-pre-wrap leading-7 [overflow-wrap:anywhere]">{message.body}</p>
    <span className="mt-3 inline-block text-sm font-semibold underline underline-offset-2">詳細を見る</span>
  </Link>;
}

export function EewDetail({ message }: { message: EewMessage }) {
  const flag = (value: boolean) => value ? "はい" : "いいえ";
  const fields = [
    ["発表日時（日本時間）", formatEewDate(message.announced_at)],
    ["発生日時（日本時間）", formatEewDate(message.origin_at)],
    ["イベントID", message.event_id], ["報数", message.serial],
    ["震源地", message.hypocenter], ["緯度", message.latitude], ["経度", message.longitude],
    ["マグニチュード", message.magnitude], ["震源の深さ（km）", message.depth_km],
    ["最大予測震度", message.max_intensity], ["情報取得元", message.source],
    ["警報", flag(message.is_warning)], ["最終報", flag(message.is_final)],
    ["キャンセル", flag(message.is_cancelled)], ["訓練", flag(message.is_training)], ["想定", flag(message.is_assumption)],
  ];
  return <article className={`min-w-0 max-w-full rounded-2xl border p-5 sm:p-6 ${eewCardClass(message)}`}>
    <EewStatus message={message} />
    {(message.is_training || message.is_assumption) && <p className="mt-4 text-lg font-bold">訓練・想定の情報を含む電文です</p>}
    <p className="mt-4 font-bold"><time dateTime={message.announced_at}>{formatEewDate(message.announced_at)}</time> 発表（日本時間）</p>
    <p className="mt-5 whitespace-pre-wrap leading-7 [overflow-wrap:anywhere]">{message.body}</p>
    <h2 className="mt-7 border-t border-current/20 pt-5 font-bold">電文の詳細</h2>
    <dl className="mt-4 grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">{fields.map(([label, value]) => <div key={String(label)} className="min-w-0">
      <dt className="text-xs opacity-75">{label}</dt>
      <dd className="mt-1 text-sm [overflow-wrap:anywhere]">{value === null || value === undefined || value === "" ? "不明" : value}</dd>
    </div>)}</dl>
  </article>;
}

// Mounted only inside ShareboardApp's signed-in branch; use the existing browser client and RLS.
export default function EewView({ client, messageId }: { client: SupabaseClient; messageId?: string }) {
  const [messages, setMessages] = useState<EewMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void Promise.resolve().then(async () => {
      if (controller.signal.aborted) return;
      setLoading(true);
      setError(null);
      setMessages([]);
      try {
        const data = await fetchEewMessages(client, messageId, controller.signal);
        if (!controller.signal.aborted) setMessages(data);
      } catch {
        if (!controller.signal.aborted) setError("地震情報を読み込めませんでした。手動更新でもう一度お試しください。");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    });
    return () => controller.abort();
  }, [client, messageId, revision]);

  return <section className="mx-auto min-w-0 max-w-3xl pb-16">
    {messageId !== undefined && <Link href="/eew" className="mb-4 inline-flex items-center gap-1 text-sm font-semibold text-[#3460fb]"><ArrowLeft size={16} aria-hidden="true" />地震情報一覧</Link>}
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><p className="text-sm font-semibold text-[#3460fb]">EEW</p><h1 className="mt-1 text-2xl font-bold sm:text-3xl">{messageId !== undefined ? "地震情報の詳細" : "地震情報"}</h1></div>
      <button type="button" disabled={loading} onClick={() => { setLoading(true); setRevision((value) => value + 1); }} className="inline-flex items-center gap-2 rounded-full border border-[#cbd9d0] bg-white px-4 py-2 text-sm font-semibold disabled:opacity-50"><RefreshCw size={16} aria-hidden="true" />{loading ? "読み込み中…" : "手動更新"}</button>
    </div>
    <p className="mt-4 text-sm leading-6 text-[#537064]">保存された緊急地震速報の電文を表示しています。自動更新は行いません。発表日時を確認してください。</p>
    <div className="mt-5" aria-busy={loading}>
      {loading ? <p role="status" className="text-sm text-[#537064]">地震情報を読み込んでいます…</p>
        : error ? <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">{error}</p>
        : messages.length === 0 ? <p className="rounded-xl border border-[#dce5df] bg-white p-5 text-sm text-[#537064]">{messageId !== undefined ? "この電文は見つからないか、閲覧できません。" : "保存された地震情報はまだありません。"}</p>
        : messageId !== undefined ? <EewDetail message={messages[0]} />
        : <div className="space-y-4">{messages.map((message) => <EewCard key={message.id} message={message} />)}</div>}
    </div>
  </section>;
}
