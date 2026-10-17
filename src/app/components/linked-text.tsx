"use client";

import { Fragment } from "react";

// Plain text only: keep HTML escaped and recognize HTTP(S), not arbitrary schemes.
export default function LinkedText({ text }: { text: string }) {
  const parts: { text: string; href?: string }[] = [];
  let end = 0;
  for (const match of text.matchAll(/https?:\/\/[^\s<>"'`「」『』（）【】、。！？]+/gi)) {
    let candidate = match[0].replace(/[.,!?;:]+$/, "");
    // Keep balanced URL parentheses, but leave enclosing prose punctuation outside.
    while (/[)\]}]$/.test(candidate)) {
      const close = candidate.at(-1)!;
      const open = { ")": "(", "]": "[", "}": "{" }[close]!;
      if (candidate.split(close).length <= candidate.split(open).length) break;
      candidate = candidate.slice(0, -1).replace(/[.,!?;:]+$/, "");
    }
    try {
      const url = new URL(candidate);
      if (!["http:", "https:"].includes(url.protocol) || !url.hostname) continue;
    } catch { continue; }
    const start = match.index!;
    parts.push({ text: text.slice(end, start) }, { text: candidate, href: candidate });
    end = start + candidate.length;
  }
  parts.push({ text: text.slice(end) });
  return <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{parts.map((part, index) => part.href
    ? <a key={index} href={part.href} target="_blank" rel="noopener noreferrer" className="text-[#3460fb] underline decoration-current/50 underline-offset-2 hover:decoration-current" onClick={(event) => event.stopPropagation()}>{part.text}</a>
    : <Fragment key={index}>{part.text}</Fragment>)}</span>;
}
