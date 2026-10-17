"use client";

import { useEffect, useRef, useState } from "react";
import { MoreHorizontal } from "lucide-react";

export type ContentAction = {
  label: string;
  run: () => void;
  disabled?: boolean;
  disabledReason?: string;
  destructive?: boolean;
  separator?: boolean;
};

export default function ContentActionsMenu({ label, items, busy }: { label: string; items: ContentAction[]; busy: boolean }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => menuRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus());
    const outside = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => { window.cancelAnimationFrame(frame); document.removeEventListener("pointerdown", outside); };
  }, [open]);

  if (!items.length) return null;
  return <div ref={rootRef} data-no-post-navigation className="relative shrink-0" onClick={(event) => event.stopPropagation()} onKeyDown={(event) => {
    if (event.key === "Escape") { event.stopPropagation(); setOpen(false); triggerRef.current?.focus(); }
    if (event.key === "Tab") setOpen(false);
    if (!open || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const buttons = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
    if (!buttons.length) return;
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next]?.focus();
  }} onBlur={(event) => {
    // Touch browsers can report a null next focus target before a menu item's
    // click. Do not unmount that item before activation; outside pointerdown,
    // Tab and Escape still close the menu without relying on this blur.
    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  }}>
    <button ref={triggerRef} type="button" aria-label={label} aria-haspopup="menu" aria-expanded={open} disabled={busy} className="grid h-11 w-11 place-items-center rounded-full text-[#537064] hover:bg-[#eef3f0] disabled:opacity-50" onClick={() => setOpen((value) => !value)}>
      <MoreHorizontal aria-hidden="true" size={20} />
    </button>
    {open && <div ref={menuRef} role="menu" aria-label={label} className="absolute right-0 top-full z-20 mt-1 w-52 max-w-[calc(100vw-2rem)] rounded-xl border border-[#dce5df] bg-white p-1 shadow-md">
      {items.map((item) => <div key={item.label} className={item.separator ? "mt-1 border-t border-[#e4ebe6] pt-1" : undefined}>
        <button type="button" role="menuitem" disabled={busy || item.disabled} title={item.disabledReason} className={`w-full rounded-lg px-3 py-2.5 text-left text-sm hover:bg-[#f4f7f5] disabled:cursor-default disabled:opacity-45 ${item.destructive ? "text-red-700" : "text-[#30463b]"}`} onClick={() => { setOpen(false); triggerRef.current?.focus(); item.run(); }}>{item.label}</button>
      </div>)}
    </div>}
  </div>;
}
