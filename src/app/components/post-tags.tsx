"use client";

import Link from "next/link";
import SortSwitch, { type SortOrder } from "./sort-switch";
import { useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";

export type Tag = { id: string; name: string; is_active: boolean; created_at?: string; description?: string | null };
export const MAX_POST_TAGS = 5;
export const tagLimitMessage = "タグは最大5件まで設定できます";

export function TagPicker({ tags, ids, onChange, disabled }: {
  tags: Tag[];
  ids: string[];
  onChange: (ids: string[]) => void;
  disabled: boolean;
}) {
  const options = tags.filter((tag) => tag.is_active || ids.includes(tag.id));

  return <fieldset disabled={disabled} className="min-w-0 space-y-2">
    <legend className="text-sm font-semibold">関連タグ（任意・最大5件）</legend>
    <p aria-live="polite" className="text-sm text-[#537064]">現在 {ids.length} / {MAX_POST_TAGS}{ids.length >= MAX_POST_TAGS && ` · ${tagLimitMessage}`}</p>
    <div className="max-h-36 space-y-1 overflow-y-auto rounded-xl border border-[#cbd9d0] p-2">
      {options.map((tag) => {
        const checked = ids.includes(tag.id);
        return <label key={tag.id} className="flex items-start gap-2 rounded-lg p-1 text-sm has-disabled:opacity-50">
          <input type="checkbox" className="mt-1" checked={checked} disabled={!checked && ids.length >= MAX_POST_TAGS} onChange={() => onChange(checked ? ids.filter((id) => id !== tag.id) : [...ids, tag.id])} />
          <span className="[overflow-wrap:anywhere]">{tag.name}{!tag.is_active && "（利用停止）"}</span>
        </label>;
      })}
      {!options.length && <p className="p-1 text-sm text-[#537064]">選択できるタグはありません。</p>}
    </div>
  </fieldset>;
}

export function TagLabels({ tags }: { tags?: Tag[] }) {
  if (!tags?.length) return null;
  return <div className="my-2 flex flex-wrap gap-2" aria-label="タグ">
    {tags.map((tag) => <Link key={tag.id} href={`/tags/${tag.id}`} className="max-w-full rounded-full border border-[#cbd9d0] px-2.5 py-1 text-xs text-[#537064] [overflow-wrap:anywhere] hover:underline">#{tag.name}{!tag.is_active && "（利用停止）"}</Link>)}
  </div>;
}

export function TagManager({ client, tags, refresh }: {
  client: SupabaseClient;
  tags: Tag[];
  refresh: () => Promise<void>;
}) {
  const [selected, setSelected] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const tag = tags.find((item) => item.id === selected);

  async function save(values: { name?: string; description?: string | null; is_active?: boolean }) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      const result = tag
        ? await client.from("tags").update(values).eq("id", tag.id)
        : await client.from("tags").insert(values);
      if (result.error) throw result.error;
      await refresh();
      if (!tag) { setName(""); setDescription(""); }
      setMessage("タグを保存しました。");
    } catch (error) {
      setMessage(typeof error === "object" && error && "code" in error && error.code === "23505" ? "同じ名前のタグが存在します。" : "タグを保存できませんでした。");
    } finally {
      setBusy(false);
    }
  }

  return <details className="mt-4 rounded-xl border border-[#cbd9d0] bg-white p-3 text-sm">
    <summary className="cursor-pointer font-semibold">タグ管理</summary>
    <form className="mt-3 flex flex-wrap gap-2" onSubmit={(event) => { event.preventDefault(); if (name.trim()) void save({ name: name.trim(), description: description.trim() || null }); }}>
      <select aria-label="管理するタグ" value={selected} disabled={busy} onChange={(event) => {
        const id = event.target.value;
        setSelected(id);
        const target = tags.find((item) => item.id === id);
        setName(target?.name ?? "");
        setDescription(target?.description ?? "");
        setMessage("");
      }} className="max-w-full rounded-lg border border-[#cbd9d0] p-2">
        <option value="">新規タグ</option>
        {tags.map((item) => <option key={item.id} value={item.id}>{item.name}{!item.is_active && "（利用停止）"}</option>)}
      </select>
      <input aria-label="タグ名" required maxLength={40} value={name} disabled={busy} onChange={(event) => setName(event.target.value)} className="min-w-0 rounded-lg border border-[#cbd9d0] p-2" />
      <textarea aria-label="タグの説明" placeholder="説明（任意）" maxLength={280} rows={2} value={description} disabled={busy} onChange={(event) => setDescription(event.target.value)} className="w-full rounded-lg border border-[#cbd9d0] p-2" />
      <button disabled={busy || !name.trim()} className="rounded-lg bg-[#3460fb] px-3 py-2 text-white disabled:opacity-50">{tag ? "変更を保存" : "タグを作成"}</button>
      {tag && <button type="button" disabled={busy} onClick={() => void save({ is_active: !tag.is_active })} className="rounded-lg border border-[#cbd9d0] px-3 py-2">{tag.is_active ? "利用停止" : "再開"}</button>}
    </form>
    <p aria-live="polite" className="mt-2 text-[#537064]">{message}</p>
  </details>;
}

export function TagCatalog({ sort, visibleIds, client, tags, loaded, loadError, counts, countError, isAdmin, refresh }: {
  sort: SortOrder;
  visibleIds: string[] | null;
  client: SupabaseClient;
  tags: Tag[];
  loaded: boolean;
  loadError: boolean;
  counts: Map<string, number> | null;
  countError: boolean;
  isAdmin: boolean;
  refresh: () => Promise<void>;
}) {

  const byId = new Map(tags.map((tag) => [tag.id, tag]));
  const visibleTags = visibleIds === null ? tags : visibleIds.flatMap((id) => byId.has(id) ? [byId.get(id)!] : []);
  return <section className="min-w-0">
    <p className="text-sm font-semibold text-[#3460fb]">TAGS</p>
    <h1 className="text-3xl font-bold">タグ一覧</h1><SortSwitch sort={sort} path="/tags" />
    {isAdmin && loaded && !loadError && <TagManager client={client} tags={tags} refresh={refresh} />}
    {loadError && <p role="alert" className="text-sm text-red-700">タグ一覧を読み込めませんでした。</p>}
    {countError && <p role="alert" className="mb-3 text-sm text-red-700">関連投稿の件数を読み込めませんでした。</p>}
    <div className="mt-5 grid min-w-0 gap-3 md:grid-cols-2">
      {visibleTags.map((tag) => <Link key={tag.id} href={`/tags/${tag.id}`} className="min-w-0 rounded-2xl border border-[#dce5df] bg-white p-5 hover:border-[#3460fb]">
        <p className="font-semibold [overflow-wrap:anywhere]">{tag.name}{!tag.is_active && <span className="ml-2 text-xs text-[#537064]">利用停止</span>}</p>
        <p className="mt-2 text-sm text-[#537064]">{counts ? `${counts.get(tag.id) ?? 0} 件の投稿` : countError ? "件数不明" : "件数を読み込み中…"}</p>
      </Link>)}
    </div>
    {!loaded && <p className="text-sm text-[#537064]">タグを読み込んでいます…</p>}
    {loaded && !loadError && !visibleTags.length && <p className="text-sm text-[#537064]">該当するタグがありません。</p>}
  </section>;
}
