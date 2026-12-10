"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ChartNoAxesColumn, FileText, Home, LayoutList, LogOut, Menu, Plus, Radio, Search, Settings2, Tag, UserRound, X } from "lucide-react";
import { NotificationBell } from "./notifications";

type ShellUser = { id: string; display_name: string; role: "user" | "member" | "admin"; email?: string | null };
export type SearchControls = {
  query: string;
  onQueryChange: (value: string) => void;
  onCompositionStart: () => void;
  onCompositionEnd: (value: string) => void;
  onClear: () => void;
};
const primaryLinks = [
  { href: "/", label: "ホーム", icon: Home },
  { href: "/topics", label: "トピック", icon: LayoutList },
  { href: "/posts", label: "投稿", icon: FileText },
  { href: "/tags", label: "タグ", icon: Tag },
];
const otherLinks = [
  { href: "/stats", label: "統計", icon: ChartNoAxesColumn },
  { href: "/eew", label: "地震情報", icon: Radio },
];
function activePath(pathname: string | null, href: string) {
  return href === "/" ? pathname === "/" : pathname === href || Boolean(pathname?.startsWith(href + "/"));
}

function Avatar({ large = false }: { large?: boolean }) {
  return <span className={`sb-avatar ${large ? "sb-avatar-large" : ""}`}><UserRound aria-hidden="true" size={large ? 25 : 19} /></span>;
}

function ShellLink({ href, label, icon: Icon, pathname, close }: {
  href: string; label: string; icon: typeof Home; pathname: string | null; close?: () => void;
}) {
  const active = activePath(pathname, href);
  return <Link href={href} onClick={close} aria-current={active ? "page" : undefined} className={`sb-nav-link ${active ? "is-active" : ""}`}><Icon aria-hidden="true" size={19} /><span>{label}</span></Link>;
}

function Navigation({ user, pathname, close }: { user: ShellUser; pathname: string | null; close?: () => void }) {
  return <nav className="sb-navigation" aria-label="メインメニュー">
    <div className="sb-nav-group">{primaryLinks.map((item) => <ShellLink key={item.href} {...item} pathname={pathname} close={close} />)}</div>
    <div className="sb-nav-group"><NotificationBell close={close} /><ShellLink href="/search" label="検索" icon={Search} pathname={pathname} close={close} /></div>
    <div className="sb-nav-group">{otherLinks.map((item) => <ShellLink key={item.href} {...item} pathname={pathname} close={close} />)}</div>
    {user.role === "admin" && <div className="sb-nav-group"><ShellLink href="/admin/notifications" label="全員通知" icon={Radio} pathname={pathname} close={close} /></div>}
  </nav>;
}

function MobileTabs({ pathname }: { pathname: string | null }) {
  const links = [primaryLinks[0], primaryLinks[2], primaryLinks[1], primaryLinks[3]];
  return <nav className="sb-mobile-tabs" aria-label="主要ページ">{links.map((item) => {
    const active = activePath(pathname, item.href);
    return <Link key={item.href} href={item.href} aria-current={active ? "page" : undefined} className={active ? "is-active" : ""}>{item.label}</Link>;
  })}</nav>;
}

export function ShellSearchInput({ query, onQueryChange, onCompositionStart, onCompositionEnd, onClear, autoFocus = false }: SearchControls & { autoFocus?: boolean }) {
  return <label className="sb-search-input"><Search aria-hidden="true" size={19} /><span className="sr-only">情報を検索</span>
    <input type="search" value={query} autoFocus={autoFocus} onChange={(event) => onQueryChange(event.target.value)} onCompositionStart={onCompositionStart} onCompositionEnd={(event) => onCompositionEnd(event.currentTarget.value)} placeholder="情報を検索" enterKeyHint="search" />
    {query && <button type="button" onClick={onClear} aria-label="検索語をクリア"><X aria-hidden="true" size={17} /></button>}
  </label>;
}

function ShellDialog({ title, close, children, drawer = false }: { title: string; close: () => void; children: ReactNode; drawer?: boolean }) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const frame = requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>("button,a,input")?.focus());
    function keydown(event: KeyboardEvent) {
      if (event.key === "Escape") close();
      if (event.key !== "Tab") return;
      const elements = ref.current?.querySelectorAll<HTMLElement>('a[href],button:not(:disabled),input:not(:disabled),[tabindex="0"]');
      if (!elements?.length) return;
      const first = elements[0], last = elements[elements.length - 1];
      if (event.shiftKey && (document.activeElement === first || !ref.current?.contains(document.activeElement))) {
        event.preventDefault(); last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !ref.current?.contains(document.activeElement))) {
        event.preventDefault(); first.focus();
      }
    }
    document.addEventListener("keydown", keydown);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("keydown", keydown);
      document.body.style.overflow = overflow;
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, [close]);
  return <div className={`sb-overlay ${drawer ? "sb-menu-overlay" : ""}`} onClick={(event) => { if (event.target === event.currentTarget) close(); }}>
    <div ref={ref} role="dialog" aria-modal="true" aria-labelledby={id} className={`sb-dialog ${drawer ? "sb-drawer" : ""}`}>
      <div className="sb-dialog-heading"><h2 id={id}>{title}</h2><button type="button" onClick={close} aria-label="閉じる" className="sb-icon-button"><X aria-hidden="true" size={21} /></button></div>{children}
    </div>
  </div>;
}

type Trend = { id: string; body: string; helpfulCount: number };
function DiscoveryPanel({ client, userId, search, searchRevision }: {
  client: SupabaseClient; userId: string; search: SearchControls; searchRevision?: string | null;
}) {
  const [wide, setWide] = useState(false);
  const [history, setHistory] = useState<string[] | null>(null);
  const [trends, setTrends] = useState<Trend[] | null>(null);
  const [historyError, setHistoryError] = useState(false);
  const [trendError, setTrendError] = useState(false);
  useEffect(() => {
    const media = window.matchMedia("(min-width: 1440px)");
    const update = () => setWide(media.matches);
    void Promise.resolve().then(update);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    if (!wide) return;
    let cancelled = false;
    void (async () => {
      const { data, error } = await client.from("search_events").select("query").eq("user_id", userId).order("searched_at", { ascending: false }).limit(20);
      if (cancelled) return;
      setHistoryError(Boolean(error));
      if (!error) setHistory(Array.from(new Set((data ?? []).map((row) => String(row.query).trim()).filter(Boolean))).slice(0, 6));
    })();
    return () => { cancelled = true; };
  }, [client, userId, wide, searchRevision]);
  useEffect(() => {
    if (!wide) return;
    let cancelled = false;
    void (async () => {
      const ranking = await client.rpc("get_popular_post_ids", { p_limit: 5 });
      if (cancelled) return;
      if (ranking.error) { setTrendError(true); return; }
      const scores = (ranking.data ?? []) as { post_id: string; helpful_count: number | string }[];
      if (!scores.length) { setTrends([]); return; }
      const result = await client.from("posts").select("id,body").in("id", scores.map((row) => row.post_id)).is("deleted_at", null).is("hidden_at", null);
      if (cancelled) return;
      setTrendError(Boolean(result.error));
      if (!result.error) {
        const byId = new Map((result.data ?? []).map((row) => [row.id, row.body]));
        setTrends(scores.filter((row) => byId.has(row.post_id)).map((row) => ({ id: row.post_id, body: byId.get(row.post_id)!, helpfulCount: Number(row.helpful_count) })));
      }
    })();
    return () => { cancelled = true; };
  }, [client, wide]);
  return <aside className="sb-discovery" aria-label="情報を探す">
    <ShellSearchInput {...search} />
    <section className="sb-discovery-section"><h2>検索履歴</h2>
      {historyError ? <p className="sb-subtle">履歴を読み込めませんでした。</p> : history === null ? <p className="sb-subtle">読み込み中…</p> : history.length ? <ul className="sb-history-list">{history.map((term) => <li key={term}><Link href={`/search?q=${encodeURIComponent(term)}`}><Search aria-hidden="true" size={15} /><span>{term}</span></Link></li>)}</ul> : <p className="sb-subtle">検索履歴はまだありません。</p>}
    </section>
    <section className="sb-discovery-section"><div className="sb-discovery-heading"><h2>人気の情報</h2><Link href="/posts?sort=popular" className="sb-text-link">一覧</Link></div>
      {trendError ? <p className="sb-subtle">人気情報を読み込めませんでした。</p> : trends === null ? <p className="sb-subtle">読み込み中…</p> : trends.length ? <ul className="sb-trend-list">{trends.map((post) => <li key={post.id}><Link href={`/posts/${post.id}`}><p>{post.body}</p><span>役に立った {post.helpfulCount}</span></Link></li>)}</ul> : <p className="sb-subtle">人気の情報はまだありません。</p>}
    </section>
  </aside>;
}

export default function AppShell({ user, client, children, search, onCompose, onSignOut, busy, overlayOpen, showRightPanel, searchRevision }: {
  user: ShellUser; client: SupabaseClient; children: ReactNode; search: SearchControls;
  onCompose: () => void; onSignOut: () => void; busy: boolean; overlayOpen: boolean;
  showRightPanel: boolean; searchRevision?: string | null;
}) {
  const pathname = usePathname();
  const [panel, setPanel] = useState<"account" | "menu" | null>(null);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const close = useCallback(() => setPanel(null), []);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    let baseline = window.innerHeight;
    let frame = 0;
    const update = () => {
      const editing = document.activeElement?.matches('input,textarea,[contenteditable="true"]');
      if (!editing) baseline = window.innerHeight;
      setKeyboardOpen(Boolean(editing && (window.innerHeight - viewport.height > 120 || baseline - viewport.height > 150)));
    };
    const onFocus = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(update); };
    viewport.addEventListener("resize", update);
    document.addEventListener("focusin", onFocus);
    document.addEventListener("focusout", onFocus);
    return () => {
      cancelAnimationFrame(frame);
      viewport.removeEventListener("resize", update);
      document.removeEventListener("focusin", onFocus);
      document.removeEventListener("focusout", onFocus);
    };
  }, []);
  return <div className={`sb-shell ${showRightPanel && !overlayOpen ? "sb-shell-with-discovery" : ""}`} data-keyboard-open={keyboardOpen} data-overlay-open={overlayOpen || Boolean(panel)}>
    <a href="#main-content" className="sb-skip-link">本文へ移動</a>
    <aside className="sb-sidebar" aria-label="サイドバー">
      <Link href="/" className="sb-brand">ShareBoard</Link>
      <button type="button" className="sb-profile" onClick={() => setPanel("account")} aria-label="アカウントを開く"><Avatar /><span><strong>{user.display_name}</strong><small>{user.role}</small></span></button>
      <Navigation user={user} pathname={pathname} />
      <button type="button" className="sb-compose" disabled={busy} onClick={onCompose}><Plus aria-hidden="true" size={19} />投稿する</button>
      <button type="button" className="sb-logout" onClick={onSignOut}><LogOut aria-hidden="true" size={18} />ログアウト</button>
    </aside>
    <header className="sb-mobile-header"><MobileTabs pathname={pathname} /></header>
    <main id="main-content" tabIndex={-1} className="sb-main">{children}</main>
    {showRightPanel && !overlayOpen && <DiscoveryPanel client={client} userId={user.id} search={search} searchRevision={searchRevision} />}
    <nav className="sb-mobile-dock" aria-label="クイック操作">
      <button type="button" className="sb-dock-item sb-dock-account" aria-label="アカウントを開く" onClick={() => setPanel("account")}><Avatar /></button>
      <NotificationBell compact />
      <Link href="/search" className="sb-dock-item" aria-label="検索" aria-current={pathname === "/search" ? "page" : undefined}><Search aria-hidden="true" size={23} /></Link>
      <button type="button" className="sb-dock-item" aria-label="メニューを開く" onClick={() => setPanel("menu")}><Menu aria-hidden="true" size={23} /></button>
      <button type="button" className="sb-dock-compose" aria-label="投稿する" onClick={onCompose} disabled={busy}><Plus aria-hidden="true" size={30} /></button>
    </nav>
    {panel === "menu" && <ShellDialog title="メニュー" close={close} drawer><Navigation user={user} pathname={pathname} close={close} /><button type="button" className="sb-logout" onClick={onSignOut}><LogOut aria-hidden="true" size={18} />ログアウト</button></ShellDialog>}
    {panel === "account" && <ShellDialog title="アカウント" close={close}>
      <div className="sb-account"><Avatar large /><h3>{user.display_name}</h3><p>{user.role}</p>{user.email && <p className="sb-subtle">{user.email}</p>}</div>
      <Link href="/notifications/settings" className="sb-nav-link" onClick={close}><Settings2 aria-hidden="true" size={19} />通知設定</Link>
      <button type="button" className="sb-logout" onClick={onSignOut}><LogOut aria-hidden="true" size={18} />ログアウト</button>
    </ShellDialog>}
  </div>;
}
