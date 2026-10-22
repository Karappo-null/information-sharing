"use client";

import { useRef, useState, type FormEvent, type ReactNode } from "react";

// Native textarea Enter inserts a newline. Submission is deliberately button-only;
// no keyboard shortcut competes with Japanese IME confirmation.
export default function ConversationForm({ initial = "", label, busy, submit, cancel, editing = false, showCancel = true, attachments }: {
  initial?: string; label: string; busy: boolean; editing?: boolean;
  submit: (event: FormEvent<HTMLFormElement>) => Promise<boolean | void>;
  cancel?: () => void;
  showCancel?: boolean; attachments?: ReactNode;
}) {
  const [body, setBody] = useState(initial);
  const [saving, setSaving] = useState(false);
  const composing = useRef(false);
  const locked = useRef(false);
  const disabled = busy || saving;
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (composing.current || locked.current || busy || !body.trim()) return;
    locked.current = true; setSaving(true);
    try {
      if (await submit(event) !== false) { setBody(""); cancel?.(); }
    } finally { locked.current = false; setSaving(false); }
  }
  return <form data-no-post-navigation className="mt-3 min-w-0 space-y-2" onSubmit={save}>
    <label className="block text-base font-normal"><span className="text-sm font-normal">{label}</span>
      <textarea name="body" value={body} onChange={(event) => setBody(event.target.value)}
        onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
        required maxLength={2000} rows={3} disabled={disabled} placeholder="本文を入力してください"
        className="mt-1 block w-full min-w-0 max-w-full resize-y rounded-xl border border-[#cbd9d0] bg-white p-3 text-base font-normal leading-7 outline-none focus:border-[#3460fb] focus:ring-2 focus:ring-[#3460fb]/15 disabled:opacity-50" />
    </label>
    {attachments}
    <div className="flex flex-wrap gap-2">
      <button type="submit" disabled={disabled || !body.trim()} className="rounded-full bg-[#3460fb] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{disabled ? "送信中…" : editing ? "保存" : "送信"}</button>
      {showCancel && <button type="button" disabled={disabled} onClick={() => { setBody(""); cancel?.(); }} className="rounded-full border border-[#cbd9d0] px-4 py-2 text-sm disabled:opacity-50">キャンセル</button>}
    </div>
  </form>;
}
