"use client";
/* eslint-disable @next/next/no-img-element */

import { useEffect, useRef, useState, type ChangeEvent } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ImagePlus, X } from "lucide-react";
import { MAX_IMAGE_COUNT, prepareImage } from "@/lib/image";
import { createCommentWithImages } from "@/lib/comment-images";
import ConversationForm from "./conversation-form";

export default function CommentComposer({ client, userId, postId, onSaved, busy }: {
  client: SupabaseClient | null; userId: string; postId: string; busy: boolean; onSaved: () => Promise<void>;
}) {
  const [images, setImages] = useState<{ file: File; url: string }[]>([]);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const lock = useRef(false);
  const urls = useRef(new Set<string>());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    const owned = urls.current;
    return () => { mounted.current = false; owned.forEach((url) => URL.revokeObjectURL(url)); owned.clear(); };
  }, []);
  async function select(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = "";
    if (lock.current || busy || !files.length) return;
    if (images.length + files.length > MAX_IMAGE_COUNT) { setError(`画像は最大${MAX_IMAGE_COUNT}枚です。`); return; }
    lock.current = true; setWorking(true); setError(null);
    const additions: { file: File; url: string }[] = [];
    try {
      for (const source of files) {
        const { file } = await prepareImage(source);
        if (!mounted.current) return;
        const url = URL.createObjectURL(file); urls.current.add(url); additions.push({ file, url });
      }
      setImages((previous) => [...previous, ...additions]);
    } catch (failure) {
      additions.forEach(({ url }) => { URL.revokeObjectURL(url); urls.current.delete(url); });
      setError(failure instanceof Error ? failure.message : "画像を処理できませんでした。");
    } finally { lock.current = false; setWorking(false); }
  }
  return <ConversationForm label="コメントを書く" busy={busy || working} showCancel={false}
    submit={async (event) => {
      if (!client || lock.current) return false;
      const body = String(new FormData(event.currentTarget).get("body") ?? "").trim();
      if (!body) return false;
      lock.current = true; setWorking(true); setError(null);
      try {
        await createCommentWithImages(client, userId, postId, body, images.map(({ file }) => file));
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : "コメントを保存できませんでした。");
        lock.current = false; setWorking(false);
        return false;
      }
      images.forEach(({ url }) => { URL.revokeObjectURL(url); urls.current.delete(url); });
      setImages([]);
      // Saving succeeded: do not retain/retry a submitted draft if reloading fails.
      try { await onSaved(); } catch { setError("コメントは保存されましたが、表示の更新に失敗しました。再読み込みしてください。"); }
      lock.current = false; setWorking(false);
      return true;
    }}
    attachments={<div className="space-y-3">
      <input ref={picker} type="file" accept="image/*" multiple disabled={busy || working} onChange={select} className="hidden" aria-label="コメントに添付する写真を選択" />
      <div className="flex flex-wrap items-center gap-3"><button type="button" disabled={busy || working || images.length >= MAX_IMAGE_COUNT} onClick={() => picker.current?.click()} className="inline-flex items-center gap-1.5 rounded-xl border border-[#cbd9d0] px-3 py-2 text-sm text-[#3460fb] disabled:opacity-50"><ImagePlus size={16} aria-hidden="true" />写真を追加</button><span className="text-xs text-[#71847b]">最大{MAX_IMAGE_COUNT}枚</span></div>
      {images.length > 0 && <div className="flex flex-wrap gap-3">{images.map(({ url }) => <div key={url} className="relative h-24 w-28 max-w-full overflow-hidden rounded-xl border border-[#dce5df] bg-white"><img src={url} alt="コメントに添付予定の写真" className="h-full w-full object-contain" /><button type="button" aria-label="写真の選択を取り消す" disabled={busy || working} onClick={() => { setImages((previous) => previous.filter((image) => image.url !== url)); URL.revokeObjectURL(url); urls.current.delete(url); }} className="absolute right-1 top-1 rounded bg-white/90 p-1 text-red-700"><X size={16} aria-hidden="true" /></button></div>)}</div>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    </div>} />;
}
