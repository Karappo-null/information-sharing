"use client";
/* eslint-disable @next/next/no-img-element */
import CommentComposer from "./comment-composer";

import Link from "next/link";
import { ChangeEvent, FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { createBrowserClient } from "@supabase/ssr";
import type { User } from "@supabase/supabase-js";
import { Bell, ArrowLeft, ArrowRight, ChevronLeft, ChevronRight, ChartNoAxesColumn, Eye, EyeOff, FileText, Home as HomeIcon, ImagePlus, LayoutList, LogOut, MessageCircle, Plus, Radio, Search, Tag as TagIcon, ThumbsUp, UserRound, X } from "lucide-react";
import { prepareImage, MAX_IMAGE_COUNT } from "@/lib/image";
import ContentActionsMenu, { type ContentAction } from "./content-actions-menu";
import LinkedText from "./linked-text";
import EewView from "./eew-view";
import { ReplyProvider, ReplyThread } from "./comment-replies";
import PostDetailViewRecorder from "./post-detail-view-recorder";
import ConversationForm from "./conversation-form";
import { AdminBroadcasts, BroadcastDetail } from "./admin-broadcasts";
import { FollowButton, NotificationBell, NotificationList, NotificationProvider, NotificationSettings } from "./notifications";
import SortSwitch, { type SortOrder } from "./sort-switch";
import { MAX_POST_TAGS, TagCatalog, TagLabels, TagPicker, tagLimitMessage, type Tag } from "./post-tags";

type Role = "user" | "member" | "admin";
type Profile = { id: string; display_name: string; role: Role };
// topic_id belongs to post_topics, never to the Post payload/type.
type PostTopicLink = { topic_id: string; topics: { id: string; title: string; deleted_at?: string | null } | null };
type Topic = { id: string; title: string; description: string | null; author_id: string; created_at: string; last_activity_at: string; deleted_at?: string | null; postCount: number; viewCount?: number };
const MAX_RELATED_TOPICS = 3;
type ComposerTopic = Pick<Topic, "id" | "title">;
type ImageRecord = { id: string; storage_path: string };
type SelectedImage = { file: File; previewUrl: string };
type Comment = { comment_images?: ImageRecord[]; id: string; post_id: string; author_id: string | null; body: string; created_at: string; updated_at: string | null; deleted_at?: string | null; hidden_at?: string | null; is_hidden?: boolean; is_deleted?: boolean; profiles: Profile | null; helpfulCount?: number; helpfulByCurrentUser?: boolean };
type Importance = "normal" | "important";
type Post = { importance: Importance; id: string; author_id: string | null; body: string; created_at: string; updated_at: string | null; deleted_at?: string | null; hidden_at?: string | null; is_hidden?: boolean; is_deleted?: boolean; profiles: Profile | null; post_topics: PostTopicLink[]; tags?: Tag[]; post_images: ImageRecord[] | null; comments: Comment[]; helpfulCount?: number; helpfulByCurrentUser?: boolean; viewCount?: number; detailViewCount?: number; conversationCount?: number };
type SearchComment = Comment & { posts: { id: string; body: string; post_topics: PostTopicLink[] } | null };
type SearchResults = { topics: Topic[]; posts: Post[]; comments: SearchComment[] };
type SearchTargetType = "topic" | "post" | "comment";
type CurrentUser = Profile & { email: string | null };
type AppStats = { user_count: number | string; topic_count: number | string; post_count: number | string; comment_count: number | string; helpful_count: number | string; topic_view_count: number | string; post_view_count: number | string; search_count: number | string };
type PageKind = "home" | "topics" | "topic" | "posts" | "search" | "stats" | "post" | "eew" | "eew-detail" | "tags" | "tag" | "notifications" | "notification-settings" | "admin-notifications" | "broadcast";
type PostControls = {
  user: CurrentUser;
  busy: boolean;
  parentInactive?: boolean;
  onCommentCreated: () => Promise<void>;
  onToggleHelpful: (post: Post) => void;
  onEdit: (post: Post) => void;
  onDelete: (post: Post) => void;
  onChangeTopic: (post: Post) => void;
  onChangeTags: (post: Post) => void;
  onChangeImportance: (post: Post) => void;
  onModerate: (target: "post" | "comment", id: string, hidden: boolean) => void;
  onCopy: (path: string | null) => void;
  onEditComment: (comment: Comment) => void;
  onDeleteComment: (comment: Comment) => void;
};

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const supabase = url && key ? createBrowserClient(url, key) : null;
const bucket = "post-images";

function operationErrorMessage(fallback: string, error: unknown): string {
  if (!error || typeof error !== "object") return fallback;
  const { code, message } = error as { code?: unknown; message?: unknown };
  const reason = typeof message === "string" ? message.trim() : "";
  if (!reason) return fallback;
  const errorCode = typeof code === "string" && code ? `${code}: ` : "";
  // Keep the returned reason, but never include row details or request/session data.
  return `${fallback}（${errorCode}${reason}）`;
}

export default function ShareboardApp({ page, topicId, postId, eewId, tagId, broadcastId, initialQuery = "", initialTag = "", sortOrder = "newest" }: { page: PageKind; topicId?: string; postId?: string; eewId?: string; tagId?: string; broadcastId?: string; initialQuery?: string; initialTag?: string; sortOrder?: SortOrder }) {
  const router = useRouter();
  const [currentUser, setCurrentUser] = useState<CurrentUser | null>(null);
  const [authReady, setAuthReady] = useState(() => !supabase);
  const [topics, setTopics] = useState<Topic[]>([]);
  const [activeTopic, setActiveTopic] = useState<Topic | null>(null);
  const [posts, setPosts] = useState<Post[]>([]);
  const [popularTopics, setPopularTopics] = useState<Topic[]>([]);
  const [importantPosts, setImportantPosts] = useState<Post[]>([]);
  const [popularPosts, setPopularPosts] = useState<Post[]>([]);
  const postListRequestRef = useRef({ main: 0, popular: 0, important: 0 });
  const [imageUrls, setImageUrls] = useState<Record<string, string>>({});
  const [selectedImages, setSelectedImages] = useState<SelectedImage[]>([]);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const selectedImageUrlsRef = useRef<string[]>([]);
  const [editingImages, setEditingImages] = useState<SelectedImage[]>([]);
  const editingImageInputRef = useRef<HTMLInputElement>(null);
  const editingImageUrlsRef = useRef<string[]>([]);
  const [imagesToDelete, setImagesToDelete] = useState<string[]>([]);
  const [lightbox, setLightbox] = useState<{ images: ImageRecord[]; index: number } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [authMode, setAuthMode] = useState<"signIn" | "signUp">("signIn");
  const [topicForm, setTopicForm] = useState<"create" | "edit" | null>(null);
  const [postComposerOpen, setPostComposerOpen] = useState(false);
  const [composerTopics, setComposerTopics] = useState<ComposerTopic[]>([]);
  const [composerTopicIds, setComposerTopicIds] = useState<string[]>([]);
  const [composerTopicsLoading, setComposerTopicsLoading] = useState(false);
  const [composerTopicsError, setComposerTopicsError] = useState<string | null>(null);
  const [editingPost, setEditingPost] = useState<Post | null>(null);
  const [editingComment, setEditingComment] = useState<Comment | null>(null);
  const [changingTopicPost, setChangingTopicPost] = useState<Post | null>(null);
  const [changingTopicIds, setChangingTopicIds] = useState<string[]>([]);
  const [classificationRetainedCount, setClassificationRetainedCount] = useState(0);
  const [classificationTopics, setClassificationTopics] = useState<ComposerTopic[]>([]);
  const [classificationLoading, setClassificationLoading] = useState(false);
  const [classificationError, setClassificationError] = useState<string | null>(null);

  const [activePost, setActivePost] = useState<Post | null>(null);
  const [postDetailError, setPostDetailError] = useState<string | null>(null);
  const postRequestRef = useRef(0);
  const [postImagesReady, setPostImagesReady] = useState(false);
  const postAnchorRef = useRef("");
  const [busy, setBusy] = useState(false);
  const [tags, setTags] = useState<Tag[]>([]);
  const [tagCatalogLoaded, setTagCatalogLoaded] = useState(false);
  const [popularTagIds, setPopularTagIds] = useState<string[] | null>(null);
  const [tagCounts, setTagCounts] = useState<Map<string, number> | null>(null);
  const [tagCountError, setTagCountError] = useState(false);
  const [tagCatalogError, setTagCatalogError] = useState(false);
  const [composerTagIds, setComposerTagIds] = useState<string[]>([]);
  const [editingTags, setEditingTags] = useState<{ postId: string; ids: string[] } | null>(null);
  const [tagFilter, setTagFilter] = useState(initialTag);
  const searchRequestRef = useRef(0);
  const invalidateSearch = useCallback(() => { searchRequestRef.current++; }, []);
  const [searchQuery, setSearchQuery] = useState(initialQuery);
  const [isSearchComposing, setIsSearchComposing] = useState(false);
  const [searchResults, setSearchResults] = useState<SearchResults | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchEventId, setSearchEventId] = useState<string | null>(null);
  const [stats, setStats] = useState<AppStats | null>(null);
  const lastLoggedSearchRef = useRef<string | null>(null);
  const isAdmin = currentUser?.role === "admin";
  const canModerate = currentUser?.role === "member" || isAdmin;

  function updateSearchInput(value: string) { setSearchQuery(value); if (!value.trim()) setSearchEventId(null); }
  function startSearchComposition() { setIsSearchComposing(true); }
  function endSearchComposition(value: string) { setSearchQuery(value); if (!value.trim()) setSearchEventId(null); setIsSearchComposing(false); }
  function clearSearch() { setIsSearchComposing(false); setSearchQuery(""); setSearchEventId(null); }

  function clearSelectedImages() { selectedImageUrlsRef.current.forEach(URL.revokeObjectURL); selectedImageUrlsRef.current = []; setSelectedImages([]); if (imageInputRef.current) imageInputRef.current.value = ""; }
  async function openPostComposer() {
    setComposerTagIds([]);
    if (!supabase || busy) return;
    setComposerTopics([]);
    setComposerTopicIds(page === "topic" && activeTopic && !activeTopic.deleted_at ? [activeTopic.id] : []);
    setComposerTopicsError(null);
    setComposerTopicsLoading(true);
    setPostComposerOpen(true);
    try {
      const { data, error } = await supabase.from("topics").select("id,title").is("deleted_at", null).order("last_activity_at", { ascending: false });
      if (error) throw error;
      setComposerTopics(data ?? []);
    } catch {
      setComposerTopicsError("投稿先のトピックを読み込めませんでした。閉じてからもう一度お試しください。");
    } finally {
      setComposerTopicsLoading(false);
    }
  }
  function closePostComposer() { if (!busy) { clearSelectedImages(); setComposerTopicIds([]); setPostComposerOpen(false); } }
  async function prepareSelectedImages(files: File[]) { return Promise.all(files.map(async (source) => { const { file } = await prepareImage(source); return { file, previewUrl: URL.createObjectURL(file) }; })); }
  async function addSelectedImages(event: ChangeEvent<HTMLInputElement>) { const files = Array.from(event.currentTarget.files ?? []); event.currentTarget.value = ""; const accepted = files.slice(0, Math.max(MAX_IMAGE_COUNT - selectedImages.length, 0)); if (files.length > accepted.length) setNotice(`画像は最大${MAX_IMAGE_COUNT}枚です。`); if (!accepted.length) return; try { const additions = await prepareSelectedImages(accepted); selectedImageUrlsRef.current.push(...additions.map((image) => image.previewUrl)); setSelectedImages((previous) => [...previous, ...additions]); } catch (error) { setNotice(error instanceof Error ? error.message : "画像を処理できませんでした。"); } }
  function removeSelectedImage(previewUrl: string) { URL.revokeObjectURL(previewUrl); selectedImageUrlsRef.current = selectedImageUrlsRef.current.filter((value) => value !== previewUrl); setSelectedImages((previous) => previous.filter((image) => image.previewUrl !== previewUrl)); }
  function clearEditingImages() { editingImageUrlsRef.current.forEach(URL.revokeObjectURL); editingImageUrlsRef.current = []; setEditingImages([]); setImagesToDelete([]); if (editingImageInputRef.current) editingImageInputRef.current.value = ""; }
  async function openPostEditor(post: Post) {
    if (!supabase || busy) return;
    const { data, error } = await supabase.rpc("get_post_for_display", { p_post_id: post.id });
    if (error || !data) return setNotice("編集する投稿を読み込めませんでした。");
    const latest = data as Post;
    if (latest.is_deleted || latest.is_hidden) return setNotice("削除済み・非表示の投稿は編集できません。");
    clearEditingImages();
    await loadImageUrls(latest.post_images ?? []);
    setEditingPost(latest);
  }
  function closePostEditor() { if (!busy) { clearEditingImages(); setEditingPost(null); } }
  async function addEditingImages(event: ChangeEvent<HTMLInputElement>) { const files = Array.from(event.currentTarget.files ?? []); event.currentTarget.value = ""; const existingCount = (editingPost?.post_images ?? []).filter((image) => !imagesToDelete.includes(image.id)).length; const accepted = files.slice(0, Math.max(MAX_IMAGE_COUNT - existingCount - editingImages.length, 0)); if (files.length > accepted.length) setNotice(`画像は最大${MAX_IMAGE_COUNT}枚です。`); if (!accepted.length) return; try { const additions = await prepareSelectedImages(accepted); editingImageUrlsRef.current.push(...additions.map((image) => image.previewUrl)); setEditingImages((previous) => [...previous, ...additions]); } catch (error) { setNotice(error instanceof Error ? error.message : "画像を処理できませんでした。"); } }
  function removeEditingImage(previewUrl: string) { URL.revokeObjectURL(previewUrl); editingImageUrlsRef.current = editingImageUrlsRef.current.filter((value) => value !== previewUrl); setEditingImages((previous) => previous.filter((image) => image.previewUrl !== previewUrl)); }

  async function setSignedInUser(user: User | null) { if (!supabase || !user) { setCurrentUser(null); return; } const { data, error } = await supabase.from("profiles").select("id,display_name,role").eq("id", user.id).single(); if (error) { setNotice("プロフィールを読み込めませんでした。Supabaseのスキーマ設定を確認してください。"); return; } setCurrentUser({ ...(data as Profile), email: user.email ?? null }); }
  async function loadImageUrls(records: ImageRecord[]) { if (!supabase) return; const loaded = await Promise.all(records.map(async (image) => { const { data } = await supabase.storage.from(bucket).download(image.storage_path); return data ? [image.id, URL.createObjectURL(data)] as const : null; })); setImageUrls((previous) => { Object.values(previous).forEach(URL.revokeObjectURL); return Object.fromEntries(loaded.filter((value): value is readonly [string, string] => value !== null)); }); }
  async function hydratePosts(basePosts: Post[]) { if (!supabase) return null; const ids = basePosts.map((post) => post.id); const commentIds = basePosts.flatMap((post) => post.comments.map((comment) => comment.id)); const [postHelpfulResult, commentHelpfulResult] = await Promise.all([ids.length ? supabase.from("post_helpful").select("post_id,user_id").in("post_id", ids) : Promise.resolve({ data: [], error: null }), commentIds.length ? supabase.from("comment_helpful").select("comment_id,user_id").in("comment_id", commentIds) : Promise.resolve({ data: [], error: null })]); if (postHelpfulResult.error || commentHelpfulResult.error) { setNotice(postHelpfulResult.error?.message ?? commentHelpfulResult.error?.message ?? "役に立ったの情報を読み込めませんでした。"); return null; } const postHelpful = postHelpfulResult.data ?? []; const commentHelpful = commentHelpfulResult.data ?? []; const next = basePosts.map((post) => ({ ...post, helpfulCount: post.is_hidden ? -1 : postHelpful.filter((helpful) => helpful.post_id === post.id).length, helpfulByCurrentUser: post.is_hidden ? false : postHelpful.some((helpful) => helpful.post_id === post.id && helpful.user_id === currentUser?.id), comments: post.comments.map((comment) => ({ ...comment, helpfulCount: comment.is_hidden ? -1 : commentHelpful.filter((helpful) => helpful.comment_id === comment.id).length, helpfulByCurrentUser: comment.is_hidden ? false : commentHelpful.some((helpful) => helpful.comment_id === comment.id && helpful.user_id === currentUser?.id) })) })); return next; }

  const loadTags = useCallback(async () => {
    if (!supabase) return;
    let rankedIds: string[] | null = null;
    if (page === "tags" && sortOrder === "popular") {
      const { data, error } = await supabase.rpc("get_popular_classification_ids", { p_kind: "tag" });
      if (error) { setTagCatalogError(true); setTagCatalogLoaded(true); return; }
      rankedIds = ((data ?? []) as { id: string }[]).map((row) => row.id);
    }
    // Keep the complete catalog for creation/editing even when the list shows popular Tags.
    const [{ data, error }, counts] = await Promise.all([
      supabase.from("tags").select("id,name,is_active,description,created_at").order(page === "tags" ? "created_at" : "name", { ascending: page !== "tags" }).order("id"),
      page === "tags" ? supabase.rpc("get_tag_post_counts") : null,
    ]);
    setTagCatalogError(Boolean(error));
    setTagCatalogLoaded(true);
    if (!error) {
      setTags(data ?? []);
      setPopularTagIds(rankedIds);
    }
    if (counts) {
      setTagCountError(Boolean(counts.error));
      if (!counts.error) setTagCounts(new Map(((counts.data ?? []) as { tag_id: string; post_count: number | string }[]).map((row) => [row.tag_id, Number(row.post_count)])));
    }
  }, [page, sortOrder]);
  useEffect(() => {
    if (currentUser?.id) void Promise.resolve().then(loadTags);
  }, [currentUser?.id, loadTags]);

  function openTagEditor(post: Post) {
    if (!post.tags) return setNotice("タグを読み込めませんでした。");
    setEditingTags({ postId: post.id, ids: post.tags.map((tag) => tag.id) });
    void loadTags();
  }

  async function savePostTags(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || !editingTags || busy) return;
    if (new Set(editingTags.ids).size > MAX_POST_TAGS) return setNotice(tagLimitMessage);
    setBusy(true);
    try {
      const { error } = await supabase.rpc("set_post_tags", { p_post_id: editingTags.postId, p_tag_ids: editingTags.ids });
      if (error) throw error;
      setEditingTags(null);
      await refreshCurrentPage();
      setNotice("タグを編集しました。");
    } catch (error) {
      setNotice(operationErrorMessage("タグを編集できませんでした。", error));
    } finally {
      setBusy(false);
    }
  }

  async function attachConversationCounts(items: Post[]): Promise<Post[]> {
    if (!supabase || !items.length) return items;
    const ids = items.map((post) => post.id);
    const [conversation, metrics, tagLinks] = await Promise.all([
      supabase.rpc("get_conversation_counts", { p_post_ids: ids }),
      supabase.rpc(canModerate ? "get_post_internal_view_counts" : "get_post_view_counts", { p_post_ids: ids }),
      supabase.from("post_tags").select("post_id,tags(id,name,is_active)").in("post_id", ids),
    ]);
    if (conversation.error) setNotice("会話数を読み込めませんでした。移行SQLの適用状況を確認してください。");
    if (metrics.error) setNotice("閲覧指標を読み込めませんでした。移行SQLの適用状況を確認してください。");
    const counts = Object.fromEntries(((conversation.data ?? []) as { post_id: string; conversation_count: number | string }[]).map((row) => [row.post_id, Number(row.conversation_count)]));
    const views = Object.fromEntries(((metrics.data ?? []) as { post_id: string; view_count?: number | string; impression_count?: number | string; detail_view_count?: number | string }[]).map((row) => [row.post_id, row]));
    const tagsByPost = new Map<string, Tag[]>();
    for (const link of (tagLinks.data ?? []) as unknown as { post_id: string; tags: Tag | null }[]) {
      if (link.tags) {
        const list = tagsByPost.get(link.post_id) ?? [];
        list.push(link.tags);
        tagsByPost.set(link.post_id, list);
      }
    }
    return items.map((post) => ({ ...post, tags: tagLinks.error ? undefined : tagsByPost.get(post.id) ?? [], conversationCount: conversation.error ? post.conversationCount : counts[post.id] ?? 0,
      viewCount: !metrics.error ? Number(views[post.id]?.impression_count ?? views[post.id]?.view_count ?? 0) : undefined,
      detailViewCount: canModerate && !metrics.error ? Number(views[post.id]?.detail_view_count ?? 0) : undefined }));
  }
  async function loadTopicPosts(topic: Topic) { if (!supabase) return; const { data, error } = await supabase.rpc("get_topic_posts_for_display", { p_topic_id: topic.id }); if (error) return setNotice(error.message); const next = await hydratePosts((data ?? []) as Post[]); if (!next) return; setPosts(await attachConversationCounts(next)); await loadImageUrls(next.flatMap((post) => post.post_images ?? [])); }
  async function loadTopicCards(limit?: number, popular = page === "topics" && sortOrder === "popular") {
    if (!supabase) return;
    let rankedIds: string[] | null = null;
    if (popular) {
      const { data, error } = await supabase.rpc("get_popular_classification_ids", { p_kind: "topic", p_limit: limit ?? null });
      if (error) return setNotice("人気のトピックを読み込めませんでした。");
      rankedIds = ((data ?? []) as { id: string }[]).map((row) => row.id);
      if (!rankedIds.length) {
        if (page === "home") setPopularTopics([]);
        else setTopics([]);
        return;
      }
    }
    let query = supabase.from("topics").select("id,title,description,author_id,created_at,last_activity_at,deleted_at").order("created_at", { ascending: false }).order("id");
    if (rankedIds) query = query.in("id", rankedIds).is("deleted_at", null);
    if (limit) query = query.limit(limit);
    const { data, error } = await query;
    if (error) return setNotice(error.message);
    const rows = data ?? [];
    if (rankedIds) {
      const rank = new Map(rankedIds.map((id, index) => [id, index]));
      rows.sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
    }
    const ids = rows.map((topic) => topic.id);
    const [{ data: postRows }, { data: viewRows }] = await Promise.all([
      ids.length ? supabase.from("post_topics").select("topic_id,posts!inner(id,deleted_at,hidden_at)").in("topic_id", ids).is("posts.deleted_at", null).is("posts.hidden_at", null) : Promise.resolve({ data: [] }),
      ids.length ? supabase.rpc("get_topic_view_counts", { p_topic_ids: ids }) : Promise.resolve({ data: [] }),
    ]);
    const counts = (postRows ?? []).reduce<Record<string, number>>((result, post) => ({ ...result, [post.topic_id]: (result[post.topic_id] ?? 0) + 1 }), {});
    const views = Object.fromEntries(((viewRows ?? []) as { topic_id: string; view_count: number | string }[]).map((view) => [view.topic_id, Number(view.view_count)]));
    const cards = rows.map((topic) => ({ ...topic, postCount: counts[topic.id] ?? 0, viewCount: views[topic.id] ?? 0 })) as Topic[];
    if (page === "home" && popular) setPopularTopics(cards);
    else setTopics(cards);
  }
  async function loadPosts(topic?: Topic, limit?: number, relatedTagId?: string, popular = ["posts", "topic", "tag"].includes(page) && sortOrder === "popular", important = false) {
    if (!supabase) return;
    if (topic && !popular) { await loadTopicPosts(topic); return; }
    const channel = page === "home" && important ? "important" : page === "home" && popular ? "popular" : "main";
    const publish = channel === "important" ? setImportantPosts : channel === "popular" ? setPopularPosts : setPosts;
    const request = ++postListRequestRef.current[channel];
    let rankedIds: string[] = [];
    if (popular) {
      const { data, error } = await supabase.rpc("get_popular_related_post_ids", { p_topic_id: topic?.id ?? null, p_tag_id: relatedTagId ?? null, p_limit: limit ?? null });
      if (request !== postListRequestRef.current[channel]) return;
      if (error) {
        publish([]);
        return setNotice("人気の情報を読み込めませんでした。");
      }
      rankedIds = ((data ?? []) as { post_id: string }[]).map((row) => row.post_id);
      if (!rankedIds.length) {
        publish([]);
        return;
      }
    }
    const fields = "id,author_id,body,importance,created_at,updated_at,deleted_at,hidden_at,profiles!posts_author_id_fkey(id,display_name,role),post_topics(topic_id,topics(id,title,deleted_at)),post_images(id,storage_path)"; let query = (relatedTagId
    ? supabase.from("posts").select(fields + ",tag_filter:post_tags!inner(tag_id)").eq("tag_filter.tag_id", relatedTagId)
    : supabase.from("posts").select(fields)).order("created_at", { ascending: false }); if (popular) query = query.in("id", rankedIds).is("deleted_at", null).is("hidden_at", null); if (important) query = query.eq("importance", "important").is("deleted_at", null).is("hidden_at", null); if (limit) query = query.limit(limit); const { data: postData, error } = await query; if (error) return setNotice(error.message); const basePosts = (postData ?? []) as unknown as Omit<Post, "comments">[];
    if (popular) {
      const rank = new Map(rankedIds.map((id, index) => [id, index]));
      basePosts.sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
    }
    const ids = basePosts.map((post) => post.id); const { data: commentData, error: commentError } = ids.length ? await supabase.from("comments").select("id,post_id,author_id,body,created_at,updated_at,deleted_at,hidden_at,profiles!comments_author_id_fkey(id,display_name,role)").in("post_id", ids).order("created_at", { ascending: false }) : { data: [], error: null }; if (commentError) return setNotice(commentError.message); const comments = (commentData ?? []) as unknown as Comment[]; const commentIds = comments.map((comment) => comment.id); const [postHelpfulResult, commentHelpfulResult] = await Promise.all([ids.length ? supabase.from("post_helpful").select("post_id,user_id").in("post_id", ids) : Promise.resolve({ data: [], error: null }), commentIds.length ? supabase.from("comment_helpful").select("comment_id,user_id").in("comment_id", commentIds) : Promise.resolve({ data: [], error: null })]); if (postHelpfulResult.error || commentHelpfulResult.error) return setNotice(postHelpfulResult.error?.message ?? commentHelpfulResult.error?.message ?? "役に立ったの情報を読み込めませんでした。"); const postHelpful = postHelpfulResult.data ?? []; const commentHelpful = commentHelpfulResult.data ?? []; const next = basePosts.map((post) => ({ ...post, is_deleted: Boolean(post.deleted_at), is_hidden: Boolean(post.hidden_at), helpfulCount: postHelpful.filter((helpful) => helpful.post_id === post.id).length, helpfulByCurrentUser: postHelpful.some((helpful) => helpful.post_id === post.id && helpful.user_id === currentUser?.id), comments: comments.filter((comment) => comment.post_id === post.id).map((comment) => ({ ...comment, is_deleted: Boolean(comment.deleted_at), is_hidden: Boolean(comment.hidden_at), helpfulCount: commentHelpful.filter((helpful) => helpful.comment_id === comment.id).length, helpfulByCurrentUser: commentHelpful.some((helpful) => helpful.comment_id === comment.id && helpful.user_id === currentUser?.id) })) })); const counted = await attachConversationCounts(next);
    if (request !== postListRequestRef.current[channel]) return;
    publish(counted);
    if (topic) await loadImageUrls(counted.flatMap((post) => post.post_images ?? []));
  }
  async function loadTopicDetail() { if (!supabase || !topicId) return; const { data, error } = await supabase.from("topics").select("id,title,description,author_id,created_at,last_activity_at,deleted_at").eq("id", topicId).single(); if (error || !data) { setNotice(error?.message ?? "トピックが見つかりません。"); return; } const [{ count }, { data: recordedCount }] = await Promise.all([supabase.from("post_topics").select("post_id", { count: "exact", head: true }).eq("topic_id", topicId), supabase.rpc("record_topic_view", { p_topic_id: topicId })]); const topic = { ...data, postCount: count ?? 0, viewCount: recordedCount === null ? 0 : Number(recordedCount) } as Topic; setActiveTopic(topic); await loadPosts(topic); }
  async function search(term: string) {
    if (!supabase) return;
    const request = ++searchRequestRef.current;
    const signature = JSON.stringify([currentUser?.id, term, tagFilter]);
    const pattern = `%${term}%`;
    const empty = Promise.resolve({ data: [], error: null });
    const fields = "id,author_id,body,importance,created_at,updated_at,deleted_at,hidden_at,profiles!posts_author_id_fkey(id,display_name,role),post_topics(topic_id,topics(id,title,deleted_at))";
    const normalizedTerm = term.toLocaleLowerCase();
    const matchingTagIds = tags.filter((tag) => normalizedTerm.includes(tag.name.toLocaleLowerCase())).map((tag) => tag.id);
    const filterFields = tagFilter ? ",tag_filter:post_tags!inner(tag_id)" : "";
    // Use a separate left embed for OR matching so it does not change the selected tag filter.
    const matchFields = matchingTagIds.length ? ",matched_tags:post_tags()" : "";
    let postQuery = supabase.from("posts").select(fields + filterFields + matchFields);
    if (tagFilter) postQuery = postQuery.eq("tag_filter.tag_id", tagFilter);
    if (matchingTagIds.length) {
      const quotedPattern = pattern.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      postQuery = postQuery.in("matched_tags.tag_id", matchingTagIds)
        .or(`body.ilike."${quotedPattern}",matched_tags.not.is.null`);
    } else if (term) {
      postQuery = postQuery.ilike("body", pattern);
    }
    setSearching(true);
    setSearchError(null);
    if (lastLoggedSearchRef.current !== signature) setSearchEventId(null);
    const [topicResult, postResult, commentResult] = await Promise.all([
      tagFilter ? empty : supabase.from("topics").select("id,title,description,author_id,created_at,last_activity_at").or(`title.ilike.${pattern},description.ilike.${pattern}`).order("last_activity_at", { ascending: false }),
      postQuery.order("created_at", { ascending: false }),
      tagFilter ? empty : supabase.from("comments").select("id,post_id,author_id,body,created_at,updated_at,deleted_at,hidden_at,profiles!comments_author_id_fkey(id,display_name,role),posts!comments_post_id_fkey(id,body,post_topics(topic_id,topics(id,title,deleted_at)))").ilike("body", pattern).order("created_at", { ascending: false }),
    ]);
    if (request !== searchRequestRef.current) return;
    const error = topicResult.error ?? postResult.error ?? commentResult.error;
    if (error) {
      setSearchError(error.message);
      setSearchResults(null);
      setSearchEventId(null);
      lastLoggedSearchRef.current = null;
    } else {
      const results: SearchResults = {
        topics: (topicResult.data ?? []).map((topic) => ({ ...topic, postCount: 0 })) as Topic[],
        posts: ((postResult.data ?? []) as unknown as Omit<Post, "post_images" | "comments">[]).map((post) => ({ ...post, post_images: null, comments: [] })),
        comments: (commentResult.data ?? []) as unknown as SearchComment[],
      };
      results.posts = await attachConversationCounts(await hydratePosts(results.posts) ?? results.posts);
      if (request !== searchRequestRef.current) return;
      if (!term) lastLoggedSearchRef.current = null;
      if (term && currentUser && lastLoggedSearchRef.current !== signature) {
        const { data: event, error: eventError } = await supabase.from("search_events").insert({ user_id: currentUser.id, query: term, result_count: results.topics.length + results.posts.length + results.comments.length }).select("id").single();
        if (request !== searchRequestRef.current) return;
        lastLoggedSearchRef.current = signature;
        setSearchEventId(eventError ? null : event?.id ?? null);
      }
      setSearchResults(results);
    }
    setSearching(false);
  }
  async function loadStats() { if (!supabase) return; const { data, error } = await supabase.rpc("get_public_stats"); if (error) return setNotice("統計を読み込めませんでした。"); setStats((data?.[0] ?? null) as AppStats | null); }
  function logSearchResultClick(targetType: SearchTargetType, targetId: string) { if (!supabase || !currentUser || !searchEventId) return; void supabase.from("search_result_clicks").insert({ search_event_id: searchEventId, user_id: currentUser.id, target_type: targetType, target_id: targetId }); }

  useEffect(() => () => { selectedImageUrlsRef.current.forEach(URL.revokeObjectURL); editingImageUrlsRef.current.forEach(URL.revokeObjectURL); }, []);
  useEffect(() => { if (!supabase) return; const start = async () => { const { data } = await supabase.auth.getUser(); await setSignedInUser(data.user); setAuthReady(true); }; void start(); const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => { void setSignedInUser(session?.user ?? null); }); return () => listener.subscription.unsubscribe();
  }, []);
  useEffect(() => { if (page !== "search") return; const timer = window.setTimeout(() => { setIsSearchComposing(false); setSearchQuery(initialQuery); setTagFilter(initialTag); }, 0); return () => window.clearTimeout(timer); }, [page, initialQuery, initialTag]);
  useEffect(() => {
    if (!currentUser) return;
    if (page !== "search" && page !== "eew" && page !== "eew-detail" && page !== "tags") {
      void Promise.resolve().then(refreshCurrentPage);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser?.id, page, topicId, postId, tagId, sortOrder]);
  useEffect(() => {
    if (page !== "post" || activePost?.id !== postId || !postImagesReady) return;
    const scrollToComment = () => {
      const hash = window.location.hash.slice(1);
      if (!/^comment-[0-9a-f-]+$/i.test(hash)) return;
      const signature = `${postId}:${hash}`;
      if (postAnchorRef.current === signature) return;
      const element = document.getElementById(hash);
      if (element) { element.scrollIntoView({ block: "start" }); postAnchorRef.current = signature; }
    };
    const frame = window.requestAnimationFrame(scrollToComment);
    window.addEventListener("hashchange", scrollToComment);
    return () => { window.cancelAnimationFrame(frame); window.removeEventListener("hashchange", scrollToComment); };
  }, [page, postId, activePost?.id, postImagesReady]);
  useEffect(() => {
    if (!currentUser || isSearchComposing) return;
    const term = searchQuery.trim();
    if (page === "search") {
      const params = new URLSearchParams();
      if (term) params.set("q", term);
      if (tagFilter) params.set("tag", tagFilter);
      window.history.replaceState(null, "", params.size ? `/search?${params}` : "/search");
    }
    const timer = window.setTimeout(() => {
      if (page === "search") {
        if ((term || tagFilter) && !tagCatalogLoaded) return;
        if (term || tagFilter) void search(term);
        else {
          lastLoggedSearchRef.current = null;
          setSearchResults(null);
          setSearchError(null);
          setSearchEventId(null);
          setSearching(false);
        }
      } else if (term) router.push(`/search?q=${encodeURIComponent(term)}`);
    }, term || tagFilter ? 400 : 0);
    return () => { window.clearTimeout(timer); invalidateSearch(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser?.id, page, searchQuery, tagFilter, tagCatalogLoaded, tags, isSearchComposing, router, invalidateSearch]);

  async function loadPostDetail() {
    if (!supabase || !postId) return;
    const request = ++postRequestRef.current;
    setPostDetailError(null);
    setPostImagesReady(false);
    const { data, error } = await supabase.rpc("get_post_for_display", { p_post_id: postId });
    if (request !== postRequestRef.current) return;
    if (error || !data) { setActivePost(null); setPostDetailError("この投稿は表示できません。削除済みか、閲覧できない状態です。"); return; }
    const hydrated = await hydratePosts([data as Post]);
    if (request !== postRequestRef.current) return;
    if (!hydrated?.length) { setPostDetailError("投稿を読み込めませんでした。"); return; }
    const counted = await attachConversationCounts(hydrated);
    if (request !== postRequestRef.current) return;
    const commentIds = counted[0].comments.map((comment) => comment.id);
    const { data: attachments, error: attachmentError } = commentIds.length
      ? await supabase.from("comment_images").select("id,comment_id,storage_path").in("comment_id", commentIds).order("created_at", { ascending: true })
      : { data: [], error: null };
    if (request !== postRequestRef.current) return;
    if (attachmentError) setNotice("コメント画像を読み込めませんでした。移行SQLの適用状況を確認してください。");
    const commentImages = (attachments ?? []) as (ImageRecord & { comment_id: string })[];
    const detailPost = { ...counted[0], comments: counted[0].comments.map((comment) => ({ ...comment, comment_images: commentImages.filter((image) => image.comment_id === comment.id) })) };
    setActivePost(detailPost);
    await loadImageUrls([...(detailPost.post_images ?? []), ...commentImages]);
    if (request === postRequestRef.current) setPostImagesReady(true);
  }
  async function refreshCurrentPage() {
    if (page === "topic") await loadTopicDetail();
    else if (page === "post") await loadPostDetail();
    else if (page === "tags") await loadTags();
    else if (page === "tag") await loadPosts(undefined, undefined, tagId);
    else if (page === "home") await Promise.all([
      loadTopicCards(10), loadTopicCards(10, true),
      loadPosts(undefined, 10), loadPosts(undefined, 10, undefined, true),
      loadPosts(undefined, 10, undefined, false, true),
    ]);
    else if (page === "topics") await loadTopicCards();
    else if (page === "posts") await loadPosts();
    else if (page === "stats") await loadStats();
    else if (page === "search" && (searchQuery.trim() || tagFilter)) await search(searchQuery.trim());
  }
  async function copyContentLink(path: string | null) {
    if (!path) return;
    try { await navigator.clipboard.writeText(new URL(path, window.location.origin).href); setNotice("リンクをコピーしました。"); }
    catch { setNotice("リンクをコピーできませんでした。ブラウザの権限を確認してください。"); }
  }
  async function moderateContent(target: "post" | "comment", id: string, hidden: boolean) {
    if (!supabase || !canModerate || busy) return;
    const reason = hidden ? "" : window.prompt("非表示の内部理由（任意）", "");
    if (reason === null) return;
    setBusy(true);
    try {
      const key = target === "post" ? "p_post_id" : "p_comment_id";
      const { error } = await supabase.rpc(hidden ? `clear_${target}_hidden` : `set_${target}_hidden`, hidden ? { [key]: id } : { [key]: id, p_reason: reason });
      if (error) throw error;
      await refreshCurrentPage();
    } catch (error) { setNotice(operationErrorMessage("運営非表示の更新に失敗しました。", error)); }
    finally { setBusy(false); }
  }
  async function openTopicChange(post: Post) {
    if (!supabase || busy || (!canModerate && post.author_id !== currentUser?.id)) return;
    setChangingTopicPost(post); setChangingTopicIds((post.post_topics ?? []).filter((link) => link.topics && !link.topics.deleted_at).map((link) => link.topic_id));
    setClassificationTopics([]); setClassificationRetainedCount(0); setClassificationLoading(true); setClassificationError(null);
    try {
      const [available, state] = await Promise.all([
        supabase.from("topics").select("id,title").is("deleted_at", null).order("last_activity_at", { ascending: false }),
        supabase.rpc("get_post_topic_edit_state", { p_post_id: post.id }),
      ]);
      if (available.error || state.error) throw available.error ?? state.error;
      const editor = (state.data as { topic_ids: string[]; retained_topic_count: number | string }[] | null)?.[0];
      if (!editor) throw new Error("関連トピックを読み込めませんでした。");
      setClassificationTopics(available.data ?? []);
      setChangingTopicIds(editor.topic_ids);
      setClassificationRetainedCount(Number(editor.retained_topic_count));
    } catch { setClassificationError("トピックを読み込めませんでした。閉じてからもう一度お試しください。"); }
    finally { setClassificationLoading(false); }
  }
  async function savePostTopic(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || !changingTopicPost || busy || (!canModerate && changingTopicPost.author_id !== currentUser?.id)) return;
    if (new Set(changingTopicIds).size + classificationRetainedCount > MAX_RELATED_TOPICS) return setNotice("関連トピックは最大3件まで設定できます");
    setBusy(true);
    try {
      const { error } = await supabase.rpc("set_post_topics", { p_post_id: changingTopicPost.id, p_topic_ids: changingTopicIds });
      if (error) throw error;
      setChangingTopicPost(null);
      await refreshCurrentPage();
      setNotice("関連トピックを編集しました。");
    } catch (error) { setNotice(operationErrorMessage("関連トピックを編集できませんでした。", error)); }
    finally { setBusy(false); }
  }

  async function authenticate(event: FormEvent<HTMLFormElement>) { event.preventDefault(); if (!supabase) return; const form = new FormData(event.currentTarget); const email = String(form.get("email")).trim(); const password = String(form.get("password")); setBusy(true); const result = authMode === "signUp" ? await supabase.auth.signUp({ email, password, options: { data: { display_name: String(form.get("display_name")).trim() } } }) : await supabase.auth.signInWithPassword({ email, password }); setBusy(false); if (result.error) return setNotice(result.error.message); if (authMode === "signUp" && !result.data.session) return setNotice("登録しました。ログインしてください。"); }
  async function saveTopic(event: FormEvent<HTMLFormElement>) { event.preventDefault(); if (!supabase) return; const form = new FormData(event.currentTarget); const values = { title: String(form.get("title")).trim(), description: String(form.get("description")).trim() || null }; setBusy(true); const result = topicForm === "edit" && activeTopic ? await supabase.rpc("update_topic_content", { p_topic_id: activeTopic.id, p_title: values.title, p_description: values.description }) : await supabase.from("topics").insert(values).select("id").single(); setBusy(false); if (result.error) return setNotice(result.error.message); setTopicForm(null); if (topicForm === "create" && result.data?.id) router.push(`/topics/${result.data.id}`); else if (page === "topic") await loadTopicDetail(); else await loadTopicCards(); }
  async function deleteTopic() { if (!supabase || !activeTopic || !isAdmin || !window.confirm(`「${activeTopic.title}」を削除します。`)) return; setBusy(true); const { error } = await supabase.rpc("soft_delete_topic", { p_topic_id: activeTopic.id }); setBusy(false); if (error) return setNotice(error.message); router.push("/topics"); }
  async function createPost(event: FormEvent<HTMLFormElement>) { event.preventDefault(); if (!supabase || !currentUser || busy) return; if (new Set(composerTopicIds).size > MAX_RELATED_TOPICS) return setNotice("関連トピックは最大3件まで設定できます"); if (composerTopicIds.some((id) => !composerTopics.some((topic) => topic.id === id))) return setNotice("関連トピックを選び直してください。"); const form = event.currentTarget; const body = String(new FormData(form).get("body")).trim(); if (!body) return; if (new Set(composerTagIds).size > MAX_POST_TAGS) return setNotice(tagLimitMessage); try { setBusy(true); const images = selectedImages; const { data: postId, error } = composerTagIds.length
      ? await supabase.rpc("create_post_with_tags", { p_body: body, p_topic_ids: composerTopicIds, p_tag_ids: composerTagIds })
      : await supabase.rpc("create_post", { p_body: body, p_topic_ids: composerTopicIds }); const post = postId ? { id: postId as string } : null; if (error || !post) throw new Error(error?.message ?? "投稿を作成できませんでした。"); const paths: string[] = []; try { for (const image of images) { const path = `${currentUser.id}/${post.id}/${crypto.randomUUID()}.webp`; const { error: uploadError } = await supabase.storage.from(bucket).upload(path, image.file, { contentType: "image/webp", upsert: false }); if (uploadError) throw new Error("画像をアップロードできませんでした。時間をおいてもう一度試してください。"); paths.push(path); } if (paths.length) { const { error: imageError } = await supabase.from("post_images").insert(paths.map((storage_path) => ({ post_id: post.id, storage_path }))); if (imageError) throw new Error("画像情報を保存できませんでした。"); } } catch (uploadError) { if (paths.length) await supabase.storage.from(bucket).remove(paths); await supabase.rpc("soft_delete_post", { p_post_id: post.id }); throw uploadError; } form.reset(); clearSelectedImages(); setPostComposerOpen(false); setComposerTopicIds([]); setNotice("投稿しました。"); await refreshCurrentPage(); } catch (error) { setNotice(error instanceof Error ? error.message : "投稿を保存できませんでした。"); } finally { setBusy(false); } }
  async function updatePost(event: FormEvent<HTMLFormElement>) { event.preventDefault(); if (!supabase || !editingPost || !currentUser) return; const body = String(new FormData(event.currentTarget).get("body")).trim(); if (!body) return; const existingImages = editingPost.post_images ?? []; const deletionTargets = existingImages.filter((image) => imagesToDelete.includes(image.id)); if (existingImages.length - deletionTargets.length + editingImages.length > MAX_IMAGE_COUNT) return setNotice(`画像は最大${MAX_IMAGE_COUNT}枚です。`); try { setBusy(true); const preparedImages = editingImages; const { error: postError } = await supabase.rpc("update_post_with_revision", { p_post_id: editingPost.id, p_body: body }); if (postError) throw postError; const uploadedPaths: string[] = []; try { for (const image of preparedImages) { const path = `${currentUser.id}/${editingPost.id}/${crypto.randomUUID()}.webp`; const { error: uploadError } = await supabase.storage.from(bucket).upload(path, image.file, { contentType: "image/webp", upsert: false }); if (uploadError) throw new Error("画像をアップロードできませんでした。時間をおいてもう一度試してください。"); uploadedPaths.push(path); } if (uploadedPaths.length) { const { error: imageInsertError } = await supabase.from("post_images").insert(uploadedPaths.map((storage_path) => ({ post_id: editingPost.id, storage_path }))); if (imageInsertError) throw new Error("画像情報を保存できませんでした。"); } } catch (uploadError) { if (uploadedPaths.length) await supabase.storage.from(bucket).remove(uploadedPaths); throw uploadError; } if (deletionTargets.length) { const { error: storageError } = await supabase.storage.from(bucket).remove(deletionTargets.map((image) => image.storage_path)); if (storageError) throw storageError; const { error: imageDeleteError } = await supabase.from("post_images").delete().in("id", deletionTargets.map((image) => image.id)); if (imageDeleteError) throw imageDeleteError; } clearEditingImages(); setEditingPost(null); await refreshCurrentPage(); } catch (error) { setNotice(error instanceof Error ? error.message : "投稿を保存できませんでした。"); } finally { setBusy(false); } }
  const handleDetailViewRecorded = useCallback(async () => {
    if (!supabase || !postId || !canModerate) return;
    try {
      const { data, error } = await supabase.rpc("get_post_internal_view_counts", { p_post_ids: [postId] });
      if (error || !data?.[0]) return;
      const row = data[0] as { impression_count: number | string; detail_view_count: number | string };
      setActivePost((previous) => previous?.id === postId ? { ...previous, viewCount: Number(row.impression_count), detailViewCount: Number(row.detail_view_count) } : previous);
    } catch { /* Metrics must not interrupt reading the Post. */ }
  }, [postId, canModerate]);
  async function recordPostView(id: string) { if (!supabase) return; const { data } = await supabase.rpc("record_post_view", { p_post_id: id }); if (data !== null) { setActivePost((previous) => previous?.id === id ? { ...previous, viewCount: Number(data) } : previous); setPosts((previous) => previous.map((post) => post.id === id ? { ...post, viewCount: Number(data) } : post)); setPopularPosts((previous) => previous.map((post) => post.id === id ? { ...post, viewCount: Number(data) } : post)); setImportantPosts((previous) => previous.map((post) => post.id === id ? { ...post, viewCount: Number(data) } : post)); } }
  async function deletePost(post: Post) { if (!supabase || !window.confirm("この投稿を削除します。")) return; const { error } = await supabase.rpc("soft_delete_post", { p_post_id: post.id }); if (error) return setNotice(error.message); await refreshCurrentPage(); }
  async function deleteImage(image: ImageRecord) { if (!supabase || !window.confirm("この画像を削除します。")) return; const { error: storageError } = await supabase.storage.from(bucket).remove([image.storage_path]); if (storageError) return setNotice(storageError.message); const { error } = await supabase.from("post_images").delete().eq("id", image.id); if (error) return setNotice(error.message); await refreshCurrentPage(); }
  async function changePostImportance(post: Post) {
    if (!supabase || !canModerate || busy) return;
    const importance: Importance = post.importance === "important" ? "normal" : "important";
    setBusy(true);
    try {
      const { error } = await supabase.rpc("set_post_importance", { p_post_id: post.id, p_importance: importance });
      if (error) throw error;
      await refreshCurrentPage();
      setNotice(importance === "important" ? "重要に設定しました。" : "通常に戻しました。");
    } catch (error) {
      setNotice(operationErrorMessage("重要度を変更できませんでした。", error));
    } finally { setBusy(false); }
  }

  async function togglePostHelpful(post: Post) { if (!supabase || !currentUser) return; const result = post.helpfulByCurrentUser ? await supabase.from("post_helpful").delete().eq("post_id", post.id).eq("user_id", currentUser.id) : await supabase.from("post_helpful").insert({ post_id: post.id, user_id: currentUser.id }); if (result.error) return setNotice(result.error.message); await refreshCurrentPage(); }
  async function toggleCommentHelpful(comment: Comment) { if (!supabase || !currentUser) return; const result = comment.helpfulByCurrentUser ? await supabase.from("comment_helpful").delete().eq("comment_id", comment.id).eq("user_id", currentUser.id) : await supabase.from("comment_helpful").insert({ comment_id: comment.id, user_id: currentUser.id }); if (result.error) return setNotice(result.error.message); await refreshCurrentPage(); }
  async function saveComment(event: FormEvent<HTMLFormElement>, postId?: string) { event.preventDefault(); if (!supabase) return false; const form = event.currentTarget; const body = String(new FormData(form).get("body")).trim(); if (!body) return false; const result = editingComment ? await supabase.rpc("update_comment_with_revision", { p_comment_id: editingComment.id, p_body: body }) : await supabase.from("comments").insert({ post_id: postId, body }); if (result.error) { setNotice(result.error.message); return false; } setEditingComment(null); await refreshCurrentPage(); return true; }
  async function deleteComment(comment: Comment) { if (!supabase || !window.confirm("このコメントを削除します。")) return; const { error } = await supabase.rpc("soft_delete_comment", { p_comment_id: comment.id }); if (error) return setNotice(error.message); await refreshCurrentPage(); }

  if (!supabase) return <Setup />;
  if (!authReady) return <Loading />;
  if (!currentUser) return <AuthScreen mode={authMode} setMode={setAuthMode} submit={authenticate} busy={busy} />;
  const detail = page === "topic";
  const activeTag = tags.find((tag) => tag.id === tagId);
  const controls: PostControls = { user: currentUser, busy, onCommentCreated: refreshCurrentPage, onToggleHelpful: togglePostHelpful, onEdit: openPostEditor, onDelete: deletePost, onChangeTopic: openTopicChange, onChangeTags: openTagEditor, onChangeImportance: changePostImportance, onModerate: moderateContent, onCopy: copyContentLink, onEditComment: setEditingComment, onDeleteComment: deleteComment };
  return <NotificationProvider key={currentUser.id} client={supabase} userId={currentUser.id}><main className="min-h-screen bg-[#f6f8f7] text-[#16251f]"><Header user={currentUser} isAdmin={isAdmin} query={searchQuery} onQueryChange={updateSearchInput} onCompositionStart={startSearchComposition} onCompositionEnd={endSearchComposition} onClear={clearSearch} autoFocusSearch={page === "search" && Boolean(searchQuery.trim())} /><div className="mx-auto max-w-6xl px-5 py-7 pb-28 sm:px-8 sm:pb-7">{page === "notifications" && <NotificationList admin={isAdmin} />}{page === "notification-settings" && <NotificationSettings />}{page === "admin-notifications" && (isAdmin ? <AdminBroadcasts /> : <p role="alert" className="text-sm text-[#537064]">この画面は管理者のみ利用できます。</p>)}{page === "broadcast" && broadcastId && <BroadcastDetail key={broadcastId} broadcastId={broadcastId} />}{page === "post" && <section className="mx-auto max-w-3xl"><Link href="/posts" className="inline-flex items-center gap-1 text-sm font-semibold text-[#3460fb]"><ArrowLeft aria-hidden="true" size={16} />投稿一覧</Link><p className="mt-4 text-sm font-semibold text-[#3460fb]">POST</p><h1 className="mt-1 text-3xl font-bold">投稿</h1>{postDetailError ? <p role="alert" className="mt-5 rounded-xl border border-[#cbd2cf] bg-white p-5 text-sm text-[#537064]">{postDetailError}</p> : activePost && activePost.id === postId ? <div className="mt-5"><div className="mb-3 text-sm">{<TopicLabels links={activePost.post_topics} />}</div><PostDetailViewRecorder onRecorded={handleDetailViewRecorded} client={supabase} postId={activePost.id} userId={currentUser.id} enabled={Boolean(isAdmin || (!activePost.is_deleted && (!activePost.is_hidden || canModerate)))} /><ReplyProvider key={`${currentUser.id}:${activePost.id}`} client={supabase} user={currentUser} postId={activePost.id} parentInactive={Boolean(activePost.is_deleted || activePost.is_hidden)} ready={postImagesReady} onChange={refreshCurrentPage} formatDate={formatContentDate} status={(deleted, hidden) => <ContentStatusBadge deleted={deleted} hidden={hidden} />}><PostCard controls={{ ...controls, parentInactive: false }} post={activePost} user={currentUser} isAdmin={isAdmin} imageUrls={imageUrls} onEdit={openPostEditor} onDelete={deletePost} onDeleteImage={deleteImage} onOpenLightbox={(images, index) => setLightbox({ images, index })} onEditComment={setEditingComment} onDeleteComment={deleteComment} onSaveComment={saveComment} onToggleHelpful={togglePostHelpful} onToggleCommentHelpful={toggleCommentHelpful} onPostVisible={recordPostView} busy={busy} /></ReplyProvider></div> : <p className="mt-5 text-sm text-[#537064]">読み込み中…</p>}</section>}{(page === "eew" || page === "eew-detail") && <EewView key={`${currentUser.id}:${eewId ?? "list"}`} client={supabase} messageId={eewId} />}{page === "stats" && <StatsPage stats={stats} />}{page === "home" && <Home controls={controls} topics={topics} posts={posts} popularPosts={popularPosts} popularTopics={popularTopics} importantPosts={importantPosts} onPostVisible={recordPostView} />}{page === "topics" && <TopicList sort={sortOrder} topics={topics} create={() => setTopicForm("create")} />}{page === "posts" && <PostList sort={sortOrder} controls={controls} posts={posts} onPostVisible={recordPostView} />}{page === "tags" && supabase && <TagCatalog sort={sortOrder} client={supabase} tags={tags} visibleIds={popularTagIds} loaded={tagCatalogLoaded} loadError={tagCatalogError} counts={tagCounts} countError={tagCountError} isAdmin={isAdmin} refresh={loadTags} />}
  {page === "tag" && <section className="min-w-0">
    <Link href="/tags" className="inline-flex items-center gap-1 text-sm font-semibold text-[#3460fb]"><ArrowLeft aria-hidden="true" size={16} />タグ一覧</Link>
    {tagCatalogError ? <p role="alert" className="mt-4 text-sm text-red-700">タグを読み込めませんでした。</p> : !tagCatalogLoaded ? <Loading /> : activeTag ? <>
      <h1 className="mt-3 flex flex-wrap items-center gap-2 text-3xl font-bold [overflow-wrap:anywhere]">{activeTag.name}{!activeTag.is_active && <span className="text-sm font-normal text-[#537064]">利用停止</span>}</h1>
      <FollowButton key={activeTag.id} kind="tag" targetId={activeTag.id} available={activeTag.is_active} />
      {activeTag.description && <p className="mt-3 whitespace-pre-wrap text-[#537064] [overflow-wrap:anywhere]">{activeTag.description}</p>}
      <SortSwitch sort={sortOrder} path={`/tags/${activeTag.id}`} /><h2 className="mb-3 mt-6 text-lg font-semibold">関連する投稿</h2>
      <PostGrid controls={controls} posts={posts} onPostVisible={recordPostView} emptyText={sortOrder === "popular" ? "人気順の対象となる投稿がありません。" : "まだ投稿がありません。"} />
    </> : <p className="mt-4 text-sm text-[#537064]">タグが見つかりません。</p>}
  </section>}
  {page === "search" && <SearchPage tagFilter={tagFilter} filters={<>
    <label className="mt-4 flex flex-wrap items-center gap-2 text-sm">
      タグで投稿を絞り込む
      <select value={tagFilter} onChange={(event) => setTagFilter(event.target.value)} className="max-w-full rounded-lg border border-[#cbd9d0] bg-white p-2">
        <option value="">すべて</option>
        {tagFilter && !tags.some((tag) => tag.id === tagFilter) && <option value={tagFilter}>選択中のタグ</option>}
        {tags.map((tag) => <option key={tag.id} value={tag.id}>{tag.name}{!tag.is_active && "（利用停止）"}</option>)}
      </select>
    </label>
    {tagCatalogError && <p role="alert" className="mt-2 text-sm text-red-700">タグ一覧を読み込めませんでした。</p>}
  </>} controls={controls} query={searchQuery} results={searchResults} error={searchError} searching={searching} onResultClick={logSearchResultClick} />}{detail && (activeTopic ? <TopicDetail sort={sortOrder} controls={controls} topic={activeTopic} posts={posts} user={currentUser} isAdmin={isAdmin} imageUrls={imageUrls} edit={() => setTopicForm("edit")} remove={deleteTopic} editPost={openPostEditor} deletePost={deletePost} deleteImage={deleteImage} openLightbox={(images, index) => setLightbox({ images, index })} editComment={setEditingComment} deleteComment={deleteComment} saveComment={saveComment} onTogglePostHelpful={togglePostHelpful} onToggleCommentHelpful={toggleCommentHelpful} onPostVisible={recordPostView} busy={busy} /> : <Loading />)}</div><MobileSearchBar query={searchQuery} onQueryChange={updateSearchInput} onCompositionStart={startSearchComposition} onCompositionEnd={endSearchComposition} onClear={clearSearch} autoFocus={page === "search" && Boolean(searchQuery.trim())} />{<><button className="fixed bottom-[calc(4.75rem+env(safe-area-inset-bottom))] right-4 z-10 inline-flex items-center gap-1.5 rounded-full bg-[#3460fb] px-4 py-2.5 text-sm font-semibold text-white shadow-sm sm:hidden" onClick={() => void openPostComposer()}><Plus aria-hidden="true" size={16} />投稿する</button><button className="fixed bottom-5 left-1/2 z-10 hidden -translate-x-1/2 items-center gap-2 rounded-full bg-[#3460fb] px-6 py-3 text-base font-semibold text-white shadow-sm sm:inline-flex" onClick={() => void openPostComposer()}><Plus aria-hidden="true" size={18} />投稿する</button></>}{postComposerOpen && <PostComposer tagPicker={tagCatalogError ? <p role="alert" className="text-sm text-red-700">タグ一覧を読み込めませんでした。</p> : <TagPicker tags={tags} ids={composerTagIds} onChange={setComposerTagIds} disabled={busy} />} topics={composerTopics} topicIds={composerTopicIds} onTopicChange={setComposerTopicIds} topicsLoading={composerTopicsLoading} topicsError={composerTopicsError} close={closePostComposer} submit={createPost} busy={busy} imageInputRef={imageInputRef} selectedImages={selectedImages} addSelectedImages={addSelectedImages} removeSelectedImage={removeSelectedImage} />}{editingTags && <Modal close={() => { if (!busy) setEditingTags(null); }}>
    <h2 className="text-xl font-bold">関連タグを編集</h2>
    <form className="mt-4 space-y-4" onSubmit={savePostTags}>
      <TagPicker tags={tags} ids={editingTags.ids} onChange={(ids) => setEditingTags({ ...editingTags, ids })} disabled={busy || tagCatalogError} />
      {tagCatalogError && <p role="alert" className="text-sm text-red-700">タグ一覧を読み込めませんでした。</p>}
      <button disabled={busy || tagCatalogError} className="rounded-xl bg-[#3460fb] px-4 py-2 text-sm text-white disabled:opacity-50">保存する</button>
    </form>
  </Modal>}{changingTopicPost && <PostTopicDialog post={changingTopicPost} topics={classificationTopics} retainedCount={classificationRetainedCount} topicIds={changingTopicIds} onChange={setChangingTopicIds} loading={classificationLoading} error={classificationError} close={() => { if (!busy) setChangingTopicPost(null); }} submit={savePostTopic} busy={busy} />}{lightbox && <ImageLightbox images={lightbox.images} index={lightbox.index} imageUrls={imageUrls} close={() => setLightbox(null)} setIndex={(index) => setLightbox((current) => current ? { ...current, index } : null)} />}{notice && <Notice text={notice} close={() => setNotice(null)} />}{topicForm && <TopicDialog mode={topicForm} topic={activeTopic} close={() => setTopicForm(null)} submit={saveTopic} busy={busy} />}{editingPost && <PostDialog post={editingPost} imageUrls={imageUrls} imagesToDelete={imagesToDelete} editingImages={editingImages} imageInputRef={editingImageInputRef} addImages={addEditingImages} removeImage={removeEditingImage} toggleImageDeletion={(id) => setImagesToDelete((previous) => previous.includes(id) ? previous.filter((imageId) => imageId !== id) : [...previous, id])} close={closePostEditor} submit={updatePost} busy={busy} />}{editingComment && <CommentDialog comment={editingComment} close={() => setEditingComment(null)} submit={(event) => saveComment(event)} busy={busy} />}</main></NotificationProvider>;
}

function Header({ user, isAdmin, query, onQueryChange, onCompositionStart, onCompositionEnd, onClear, autoFocusSearch }: { user: CurrentUser; isAdmin: boolean; query: string; onQueryChange: (value: string) => void; onCompositionStart: () => void; onCompositionEnd: (value: string) => void; onClear: () => void; autoFocusSearch: boolean }) {
  const pathname = usePathname();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const closeDrawer = () => setDrawerOpen(false);
  const signOut = () => void supabase?.auth.signOut();
  return <><aside className="app-sidebar fixed inset-y-0 left-0 z-20 hidden w-60 flex-col border-r border-[#dce5df] bg-white p-5 lg:flex"><Link href="/" className="text-xl font-bold">ShareBoard</Link><div className="mt-7 flex items-center gap-3"><Avatar /><div className="min-w-0"><p className="truncate text-sm font-semibold">{user.display_name}</p><p className="text-xs text-[#71847b]">{isAdmin ? "admin" : user.role}</p></div></div><nav className="mt-8 space-y-1"><NavigationLink href="/" label="ホーム" icon={<HomeIcon aria-hidden="true" size={18} />} active={pathname === "/"} /><NavigationLink href="/topics" label="トピック" icon={<LayoutList aria-hidden="true" size={18} />} active={Boolean(pathname?.startsWith("/topics"))} /><NavigationLink href="/posts" label="投稿" icon={<FileText aria-hidden="true" size={18} />} active={Boolean(pathname === "/posts" || pathname?.startsWith("/posts/"))} /><NavigationLink href="/tags" label="タグ" icon={<TagIcon aria-hidden="true" size={18} />} active={Boolean(pathname === "/tags" || pathname?.startsWith("/tags/"))} /><NavigationLink href="/search" label="検索" icon={<Search aria-hidden="true" size={18} />} active={pathname === "/search"} /><NavigationLink href="/stats" label="統計" icon={<ChartNoAxesColumn aria-hidden="true" size={18} />} active={pathname === "/stats"} /><NavigationLink href="/eew" label="地震情報" icon={<Radio aria-hidden="true" size={18} />} active={Boolean(pathname === "/eew" || pathname?.startsWith("/eew/"))} /><NotificationBell />{isAdmin && <NavigationLink href="/admin/notifications" label="全員通知" icon={<Bell aria-hidden="true" size={18} />} active={pathname === "/admin/notifications"} />}</nav><button type="button" className="mt-auto inline-flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm text-[#537064] hover:bg-[#f4f7f5]" onClick={signOut}><LogOut aria-hidden="true" size={18} />ログアウト</button></aside><header className="sticky top-0 z-10 border-b border-[#dce5df] bg-white/95 backdrop-blur lg:ml-60"><div className="lg:hidden"><div className="grid h-14 grid-cols-3 items-center px-4"><button type="button" aria-label="メニューを開く" onClick={() => setDrawerOpen(true)} className="justify-self-start"><Avatar /></button><Link href="/" className="justify-self-center text-base font-bold">ShareBoard</Link><NotificationBell compact /></div><PrimaryTabs pathname={pathname} /></div><div className="mx-auto hidden max-w-6xl px-8 py-5 lg:block"><div className="max-w-2xl"><SearchInput query={query} onQueryChange={onQueryChange} onCompositionStart={onCompositionStart} onCompositionEnd={onCompositionEnd} onClear={onClear} autoFocus={autoFocusSearch} /></div><div className="mt-5"><PrimaryTabs pathname={pathname} /></div></div></header>{drawerOpen && <MobileDrawer user={user} isAdmin={isAdmin} pathname={pathname} close={closeDrawer} signOut={signOut} />}</>;
}
function Avatar() { return <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[#e7ece9] text-[#537064]"><UserRound aria-hidden="true" size={18} /></span>; }
function PrimaryTabs({ pathname }: { pathname: string | null }) { return <nav className="flex gap-6 px-4 text-sm font-semibold sm:px-0"><TabLink href="/" label="ホーム" active={pathname === "/"} /><TabLink href="/topics" label="トピック" active={Boolean(pathname?.startsWith("/topics"))} /><TabLink href="/posts" label="投稿" active={Boolean(pathname === "/posts" || pathname?.startsWith("/posts/"))} /></nav>; }
function TabLink({ href, label, active }: { href: string; label: string; active: boolean }) { return <Link href={href} className={`relative py-3 text-sm ${active ? "text-[#16251f]" : "text-[#71847b]"}`}>{label}{active && <span className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-[#3460fb]" />}</Link>; }
function NavigationLink({ href, label, icon, active, close }: { href: string; label: string; icon: React.ReactNode; active: boolean; close?: () => void }) { return <Link href={href} onClick={close} className={`flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium ${active ? "bg-[#eef1ff] text-[#3460fb]" : "text-[#537064] hover:bg-[#f4f7f5]"}`}>{icon}{label}</Link>; }
function MobileDrawer({ user, isAdmin, pathname, close, signOut }: { user: CurrentUser; isAdmin: boolean; pathname: string | null; close: () => void; signOut: () => void }) { return <div className="fixed inset-0 z-30 lg:hidden"><button type="button" aria-label="メニューを閉じる" className="absolute inset-0 bg-[#16251f]/35" onClick={close} /><aside className="relative flex h-full w-[min(18rem,82vw)] flex-col bg-white p-5 shadow-xl"><div className="flex items-start justify-between"><div className="flex items-center gap-3"><Avatar /><div className="min-w-0"><p className="truncate font-semibold">{user.display_name}</p><p className="text-sm text-[#71847b]">{isAdmin ? "admin" : user.role}</p></div></div><button type="button" aria-label="メニューを閉じる" className="p-1 text-[#537064]" onClick={close}><X aria-hidden="true" size={20} /></button></div><nav className="mt-8 space-y-1"><NavigationLink href="/" label="ホーム" icon={<HomeIcon aria-hidden="true" size={18} />} active={pathname === "/"} close={close} /><NavigationLink href="/topics" label="トピック" icon={<LayoutList aria-hidden="true" size={18} />} active={Boolean(pathname?.startsWith("/topics"))} close={close} /><NavigationLink href="/posts" label="投稿" icon={<FileText aria-hidden="true" size={18} />} active={Boolean(pathname === "/posts" || pathname?.startsWith("/posts/"))} close={close} /><NavigationLink href="/tags" label="タグ" icon={<TagIcon aria-hidden="true" size={18} />} active={Boolean(pathname === "/tags" || pathname?.startsWith("/tags/"))} close={close} /><NavigationLink href="/search" label="検索" icon={<Search aria-hidden="true" size={18} />} active={pathname === "/search"} close={close} /><NavigationLink href="/stats" label="統計" icon={<ChartNoAxesColumn aria-hidden="true" size={18} />} active={pathname === "/stats"} close={close} /><NavigationLink href="/eew" label="地震情報" icon={<Radio aria-hidden="true" size={18} />} active={Boolean(pathname === "/eew" || pathname?.startsWith("/eew/"))} close={close} /><NotificationBell close={close} />{isAdmin && <NavigationLink href="/admin/notifications" label="全員通知" icon={<Bell aria-hidden="true" size={18} />} active={pathname === "/admin/notifications"} close={close} />}</nav><button type="button" className="mt-auto inline-flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm text-[#537064] hover:bg-[#f4f7f5]" onClick={signOut}><LogOut aria-hidden="true" size={18} />ログアウト</button></aside></div>; }
function SearchInput({ query, onQueryChange, onCompositionStart, onCompositionEnd, onClear, autoFocus = false }: { query: string; onQueryChange: (value: string) => void; onCompositionStart: () => void; onCompositionEnd: (value: string) => void; onClear: () => void; autoFocus?: boolean }) { return <label className="flex items-center gap-2 rounded-full border border-[#cbd9d0] bg-white px-4 py-2.5 shadow-sm"><Search aria-hidden="true" size={18} className="shrink-0 text-[#537064]" /><input autoFocus={autoFocus} value={query} onChange={(event) => onQueryChange(event.target.value)} onCompositionStart={onCompositionStart} onCompositionEnd={(event) => onCompositionEnd(event.currentTarget.value)} enterKeyHint="search" placeholder="情報を検索..." className="min-w-0 flex-1 bg-transparent text-sm outline-none" />{query && <button type="button" aria-label="検索語をクリア" onClick={onClear} className="shrink-0 text-[#537064]"><X aria-hidden="true" size={16} /></button>}</label>; }
function MobileSearchBar({ query, onQueryChange, onCompositionStart, onCompositionEnd, onClear, autoFocus }: { query: string; onQueryChange: (value: string) => void; onCompositionStart: () => void; onCompositionEnd: (value: string) => void; onClear: () => void; autoFocus: boolean }) { return <div className="fixed bottom-[calc(0.75rem+env(safe-area-inset-bottom))] left-1/2 z-10 w-[calc(100%-2rem)] -translate-x-1/2 lg:hidden"><SearchInput query={query} onQueryChange={onQueryChange} onCompositionStart={onCompositionStart} onCompositionEnd={onCompositionEnd} onClear={onClear} autoFocus={autoFocus} /></div>; }
function Home({ controls, topics, posts, popularTopics = [], popularPosts = [], importantPosts = [], onPostVisible }: { controls: PostControls; topics: Topic[]; posts: Post[]; popularTopics?: Topic[]; popularPosts?: Post[]; importantPosts?: Post[]; onPostVisible: (id: string) => void }) {
  const topicCards = (items: Topic[]) => <div className="grid min-w-0 gap-3 md:grid-cols-2">{items.map((topic) => <TopicCard key={topic.id} topic={topic} />)}</div>;
  return <div className="space-y-10">
    {importantPosts.length > 0 && <section><h1 className="mb-4 text-2xl font-bold">重要な投稿</h1><PostGrid controls={controls} posts={importantPosts} onPostVisible={onPostVisible} /></section>}
    {popularTopics.length > 0 && <section><SectionTitle title="人気のトピック" moreHref="/topics?sort=popular" />{topicCards(popularTopics)}</section>}
    {popularPosts.length > 0 && <section><SectionTitle title="人気の投稿" moreHref="/posts?sort=popular" /><PostGrid controls={controls} posts={popularPosts} onPostVisible={onPostVisible} /></section>}
    <section><SectionTitle title="最近のトピック" moreHref="/topics" />{topicCards(topics)}{!topics.length && <Empty text="まだトピックがありません。" />}</section>
    <section><SectionTitle title="最近の投稿" moreHref="/posts" /><PostGrid controls={controls} posts={posts} onPostVisible={onPostVisible} /></section>
  </div>;
}
function TopicList({ sort = "newest", topics, create }: { sort?: SortOrder; topics: Topic[]; create: () => void }) { return <section className="min-w-0"><div className="mb-5 flex flex-col items-stretch gap-3 sm:flex-row sm:items-center sm:justify-between"><div className="min-w-0"><p className="text-sm font-semibold text-[#3460fb]">TOPICS</p><h1 className="text-3xl font-bold">トピック一覧</h1></div><button className="inline-flex w-full items-center justify-center gap-1.5 rounded-full bg-[#3460fb] px-4 py-3 text-sm font-semibold text-white sm:w-auto sm:py-2" onClick={create}><Plus aria-hidden="true" size={16} />トピックを作成</button></div><SortSwitch sort={sort} path="/topics" /><div className="grid min-w-0 gap-3 md:grid-cols-2">{topics.map((topic) => <TopicCard key={topic.id} topic={topic} />)}</div>{topics.length === 0 && <Empty text="まだトピックがありません。" />}</section>; }
function TopicDetail({ sort = "newest", controls, topic, posts, user, isAdmin, imageUrls, edit, remove, editPost, deletePost, deleteImage, openLightbox, editComment, deleteComment, saveComment, onTogglePostHelpful, onToggleCommentHelpful, onPostVisible, busy }: { sort?: SortOrder; controls: PostControls; topic: Topic; posts: Post[]; user: CurrentUser; isAdmin: boolean; imageUrls: Record<string, string>; edit: () => void; remove: () => void; editPost: (post: Post) => void; deletePost: (post: Post) => void; deleteImage: (image: ImageRecord) => void; openLightbox: (images: ImageRecord[], index: number) => void; editComment: (comment: Comment) => void; deleteComment: (comment: Comment) => void; saveComment: (event: FormEvent<HTMLFormElement>, postId: string) => Promise<boolean>; onTogglePostHelpful: (post: Post) => void; onToggleCommentHelpful: (comment: Comment) => void; onPostVisible: (id: string) => void; busy: boolean }) { const canEditTopic = isAdmin || topic.author_id === user.id; return <section className="pb-24"><div className="mb-6"><Link href="/topics" className="inline-flex items-center gap-1 text-sm font-semibold text-[#3460fb]"><ArrowLeft aria-hidden="true" size={16} />トピック一覧</Link><div className="mt-3 flex flex-wrap items-start justify-between gap-3"><div><h1 className="flex flex-wrap items-center gap-2 text-3xl font-bold sm:text-4xl">{topic.title}<ContentStatusBadge deleted={Boolean(topic.deleted_at)} hidden={false} /></h1><FollowButton key={topic.id} kind="topic" targetId={topic.id} available={!topic.deleted_at} />{topic.description && <p className="mt-3 text-[#537064]">{topic.description}</p>}</div><div className="flex gap-2">{canEditTopic && <button className="rounded-full border border-[#cbd9d0] px-3 py-2 text-sm" onClick={edit}>編集</button>}{isAdmin && <button className="rounded-full border border-red-200 px-3 py-2 text-sm text-red-700" onClick={remove}>削除</button>}</div></div></div><SortSwitch sort={sort} path={`/topics/${topic.id}`} /><div className="mb-4 text-sm text-[#71847b]">{posts.length} 件の投稿</div><div className="space-y-3">{posts.length ? posts.map((post) => <PostCard navigable controls={{ ...controls, parentInactive: false }} key={post.id} post={post} user={user} isAdmin={isAdmin} imageUrls={imageUrls} onEdit={editPost} onDelete={deletePost} onDeleteImage={deleteImage} onOpenLightbox={openLightbox} onEditComment={editComment} onDeleteComment={deleteComment} onSaveComment={saveComment} onToggleHelpful={onTogglePostHelpful} onToggleCommentHelpful={onToggleCommentHelpful} onPostVisible={onPostVisible} busy={busy} />) : <Empty text={sort === "popular" ? "人気順の対象となる投稿がありません。" : "最初の投稿を追加して、会話を始めましょう。"} />}</div></section>; }
function PostList({ sort = "newest", controls, posts, onPostVisible }: { sort?: "newest" | "popular"; controls: PostControls; posts: Post[]; onPostVisible: (id: string) => void }) { return <section><div className="mb-5"><p className="text-sm font-semibold text-[#3460fb]">POSTS</p><h1 className="text-3xl font-bold">投稿一覧</h1><SortSwitch sort={sort} path="/posts" /></div><PostGrid controls={controls} posts={posts} onPostVisible={onPostVisible} emptyText={sort === "popular" ? "人気順の対象となる投稿がありません。" : "まだ投稿がありません。"} /></section>; }
function PostGrid({ controls, posts, onPostVisible, emptyText = "まだ投稿がありません。" }: { emptyText?: string; controls: PostControls; posts: Post[]; onPostVisible: (id: string) => void }) { return <><div className="grid min-w-0 gap-3 md:grid-cols-2">{posts.map((post) => <HomePostSummary controls={controls} key={post.id} post={post} onPostVisible={onPostVisible} />)}</div>{posts.length === 0 && <Empty text={emptyText} />}</>; }
function SearchPage({ tagFilter, filters, controls, query, results, error, searching, onResultClick }: { tagFilter: string; filters: React.ReactNode; controls: PostControls; query: string; results: SearchResults | null; error: string | null; searching: boolean; onResultClick: (targetType: SearchTargetType, targetId: string) => void }) { const count = results ? results.topics.length + results.posts.length + results.comments.length : 0; return <section className="mx-auto max-w-3xl"><p className="text-sm font-semibold text-[#3460fb]">SEARCH</p><h1 className="mt-1 text-3xl font-bold">検索</h1>{(query.trim() || tagFilter) ? <div className="mt-4"><p className="text-lg font-semibold">{query.trim() ? `「${query.trim()}」の検索結果` : "タグに一致する投稿"}</p>{results && !searching && !error && <><p className="mt-1 text-sm text-[#537064]">{count}件</p>{filters}</>}</div> : <p className="mt-4 text-sm text-[#537064]">検索バーからキーワードを入力してください。</p>}{searching && <p className="mt-5 text-sm text-[#537064]">検索中…</p>}{error && <div className="mt-5 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">検索中にエラーが発生しました。{error}</div>}{results && !searching && !error && (count ? <div className="mt-8 space-y-8"><SearchTopics topics={results.topics} onResultClick={onResultClick} /><SearchPosts controls={controls} posts={results.posts} onResultClick={onResultClick} /><SearchComments controls={controls} comments={results.comments} onResultClick={onResultClick} /></div> : <div className="mt-6"><Empty text="該当する情報が見つかりませんでした。" /></div>)}</section>; }
function StatsPage({ stats }: { stats: AppStats | null }) { const format = (value: number | string) => new Intl.NumberFormat("ja-JP").format(Number(value)); const content = stats ? [{ label: "ユーザー", value: stats.user_count }, { label: "トピック", value: stats.topic_count }, { label: "投稿", value: stats.post_count }, { label: "コメント", value: stats.comment_count }] : []; const activity = stats ? [{ label: "Helpful", value: stats.helpful_count }, { label: "Topic閲覧", value: stats.topic_view_count }, { label: "Post表示", value: stats.post_view_count }, { label: "検索回数", value: stats.search_count }] : []; const cards = (items: { label: string; value: number | string }[]) => <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">{items.map((item) => <div key={item.label} className="rounded-2xl border border-[#dce5df] bg-white p-5"><p className="text-sm text-[#71847b]">{item.label}</p><p className="mt-2 text-3xl font-bold tracking-tight">{format(item.value)}</p></div>)}</div>; return <section><p className="text-sm font-semibold text-[#3460fb]">STATS</p><h1 className="mt-1 text-3xl font-bold">ShareBoardの統計</h1>{stats ? <div className="mt-8 space-y-9"><section><h2 className="mb-3 text-lg font-bold">コンテンツ</h2>{cards(content)}</section><section><h2 className="mb-3 text-lg font-bold">利用状況</h2>{cards(activity)}</section></div> : <p className="mt-6 text-sm text-[#537064]">統計を読み込んでいます…</p>}</section>; }
function SearchTopics({ topics, onResultClick }: { topics: Topic[]; onResultClick: (targetType: SearchTargetType, targetId: string) => void }) { if (!topics.length) return null; return <section><h2 className="mb-3 text-lg font-bold">トピック</h2><div className="grid gap-3 md:grid-cols-2">{topics.map((topic) => <Link key={topic.id} href={`/topics/${topic.id}`} onClick={() => onResultClick("topic", topic.id)} className="rounded-2xl border border-[#dce5df] bg-white p-5 shadow-sm"><p className="font-bold">{topic.title}</p>{topic.description && <p className="mt-2 line-clamp-2 text-sm leading-6 text-[#537064]">{topic.description}</p>}<time className="mt-3 block text-xs text-[#71847b]">最終更新 {formatDate(topic.last_activity_at)}</time></Link>)}</div></section>; }
function SearchPosts({ posts, controls, onResultClick }: { posts: Post[]; controls: PostControls; onResultClick: (targetType: SearchTargetType, targetId: string) => void }) {
  const router = useRouter();
  if (!posts.length) return null;
  return <section><h2 className="mb-3 text-lg font-bold">投稿</h2><div className="space-y-3">{posts.map((post) => {
    const href = postLink(post);
    const content = <><p className="mt-2 line-clamp-3 whitespace-pre-wrap leading-7"><LinkedText text={post.body} /></p><div className="mt-3 flex gap-3 text-xs text-[#71847b]"><span>{post.profiles?.display_name ?? "メンバー"}</span><Link href={href} onClick={() => onResultClick("post", post.id)}><time>{formatDate(post.created_at)}</time></Link></div><TagLabels tags={post.tags} /><PostEngagement post={post} controls={controls} /></>;
    return <article key={post.id} onClick={(event) => { if (shouldNavigatePostCard(event.target) && !window.getSelection()?.toString()) { onResultClick("post", post.id); router.push(href); } }} className="rounded-2xl border border-[#dce5df] bg-white p-5 shadow-sm"><div className="flex items-start justify-between gap-2"><div className="flex min-w-0 flex-wrap items-center gap-2"><ImportanceBadge importance={post.importance} /><TopicLabels links={post.post_topics} /></div><PostMenu post={post} controls={controls} /></div><div className="min-w-0 max-w-full">{content}</div></article>;
  })}</div></section>;
}
function SearchComments({ comments, controls, onResultClick }: { comments: SearchComment[]; controls: PostControls; onResultClick: (targetType: SearchTargetType, targetId: string) => void }) {
  const router = useRouter();
  if (!comments.length) return null;
  return <section><h2 className="mb-3 text-lg font-bold">コメント</h2><div className="space-y-3">{comments.map((comment) => {
    const post = comment.posts;
    const href = commentLink(comment);
    const content = <><p className="mt-3 text-xs font-semibold text-[#71847b]">元の投稿</p><p className="mt-1 line-clamp-2 whitespace-pre-wrap text-sm leading-6 text-[#537064]"><LinkedText text={post?.body ?? "親投稿を取得できませんでした。"} /></p><p className="mt-3 text-xs font-semibold text-[#71847b]">コメント</p><p className="mt-1 line-clamp-3 whitespace-pre-wrap leading-7"><LinkedText text={comment.body} /></p><div className="mt-3 flex gap-3 text-xs text-[#71847b]"><span>{comment.profiles?.display_name ?? "メンバー"}</span><Link href={href} onClick={() => onResultClick("comment", comment.id)}><time>{formatDate(comment.created_at)}</time></Link></div></>;
    return <article key={comment.id} onClick={(event) => { if (shouldNavigatePostCard(event.target) && !window.getSelection()?.toString()) { onResultClick("comment", comment.id); router.push(href); } }} className="rounded-2xl border border-[#dce5df] bg-white p-5 shadow-sm"><div className="flex items-start justify-between gap-2"><TopicLabels links={post?.post_topics ?? []} /><CommentMenu comment={comment} controls={controls} /></div><div className="min-w-0 max-w-full">{content}</div></article>;
  })}</div></section>;
}
function SectionTitle({ title, moreHref }: { title: string; moreHref: string }) { return <div className="mb-4 flex items-center justify-between gap-3"><h1 className="text-2xl font-bold">{title}</h1><Link href={moreHref} className="inline-flex items-center gap-1 text-sm font-semibold text-[#3460fb]">もっと見る<ArrowRight aria-hidden="true" size={16} /></Link></div>; }
function ImportanceBadge({ importance }: { importance?: Importance }) {
  return importance === "important" ? <span className="inline-flex shrink-0 rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-800">重要</span> : null;
}
function TopicCard({ topic }: { topic: Topic }) { const inactive = Boolean(topic.deleted_at); return <Link href={`/topics/${topic.id}`} className={`flex h-full min-w-0 w-full max-w-full flex-col rounded-2xl border p-5 shadow-sm transition hover:border-[#9fb4ff] ${inactive ? "border-[#cbd2cf] bg-[#edf0ef]" : "border-[#dce5df] bg-white"}`}><h2 className="flex flex-wrap items-center gap-2 break-words font-bold"><span>{topic.title}</span><ContentStatusBadge deleted={Boolean(topic.deleted_at)} hidden={false} /></h2>{topic.description && <p className="mt-2 break-words line-clamp-2 text-sm leading-6 text-[#537064]">{topic.description}</p>}<div className="mt-auto flex flex-wrap gap-x-4 gap-y-1 pt-4 text-xs text-[#71847b]"><span>{topic.postCount}件の投稿</span><ViewCount count={topic.viewCount ?? 0} /><span>更新: {formatContentDate(topic.last_activity_at)}</span></div></Link>; }
function HomePostSummary({ post, controls, onPostVisible }: { post: Post; controls: PostControls; onPostVisible: (id: string) => void }) {
  const router = useRouter();
  const href = postLink(post);
  const viewRef = usePostViewObserver(post.id, onPostVisible);
  const bodyRef = useRef<HTMLParagraphElement>(null);
  const [isTruncated, setIsTruncated] = useState(false);
  useEffect(() => { const body = bodyRef.current; if (!body) return; const update = () => setIsTruncated(body.scrollHeight > body.clientHeight + 1); update(); const observer = new ResizeObserver(update); observer.observe(body); return () => observer.disconnect(); }, [post.body]);
  const inactive = Boolean(post.is_deleted || post.is_hidden);
  const content = <><p ref={bodyRef} className="mt-2 line-clamp-5 whitespace-pre-wrap leading-7"><LinkedText text={post.body} /></p><div className="mt-auto flex flex-wrap gap-x-3 gap-y-1 pt-3 text-xs text-[#71847b]"><span>{post.profiles?.display_name ?? "メンバー"}</span><Link href={href}><time>{formatContentDate(post.created_at)}</time></Link></div></>;
  return <article ref={viewRef} onClick={(event) => { if (shouldNavigatePostCard(event.target) && !window.getSelection()?.toString()) router.push(href); }} className={`flex h-full min-w-0 w-full max-w-full flex-col rounded-2xl border p-5 shadow-sm transition hover:border-[#9fb4ff] ${inactive ? "border-[#cbd2cf] bg-[#edf0ef]" : "border-[#dce5df] bg-white"}`}>
    <div className="flex items-start justify-between gap-2"><div className="flex min-w-0 flex-wrap items-center gap-2"><TopicLabels links={post.post_topics} /><ImportanceBadge importance={post.importance} /><ContentStatusBadge deleted={Boolean(post.is_deleted)} hidden={Boolean(post.is_hidden)} /></div><PostMenu post={post} controls={controls} /></div>
    <div className="flex min-w-0 flex-1 flex-col">{content}</div>
    <TagLabels tags={post.tags} /><PostEngagement post={post} controls={controls} />
    <div className="mt-3 min-h-5">{isTruncated && <Link href={href} className="inline-flex text-sm font-semibold text-[#3460fb] hover:underline">続きを見る</Link>}</div>
  </article>;
}
function PostCard({ navigable = false, controls, post, user, isAdmin, imageUrls, onOpenLightbox, onToggleCommentHelpful, onPostVisible, busy }: { navigable?: boolean; controls: PostControls; post: Post; user: CurrentUser; isAdmin: boolean; imageUrls: Record<string, string>; onEdit: (post: Post) => void; onDelete: (post: Post) => void; onDeleteImage: (image: ImageRecord) => void; onOpenLightbox: (images: ImageRecord[], index: number) => void; onEditComment: (comment: Comment) => void; onDeleteComment: (comment: Comment) => void; onSaveComment: (event: FormEvent<HTMLFormElement>, postId: string) => Promise<boolean>; onToggleHelpful: (post: Post) => void; onToggleCommentHelpful: (comment: Comment) => void; onPostVisible: (id: string) => void; busy: boolean }) {
  const router = useRouter();
  const canModerate = user.role === "member" || isAdmin;
  const inactive = Boolean(post.is_deleted || post.is_hidden || controls.parentInactive);
  const viewRef = usePostViewObserver(post.id, onPostVisible);
  const images = post.post_images ?? [];
  if (post.is_hidden && !canModerate) return <article ref={viewRef} id={`post-${post.id}`} onClick={(event) => { if (navigable && shouldNavigatePostCard(event.target) && !window.getSelection()?.toString()) router.push(postLink(post)); }} className="scroll-mt-6 rounded-2xl border border-[#cbd2cf] bg-[#edf0ef] p-5 shadow-sm"><div className="flex items-center gap-2 text-sm text-[#66756f]"><EyeOff aria-hidden="true" size={18} /><p>この投稿は運営者により非表示になっています。</p></div></article>;
  return <article ref={viewRef} id={`post-${post.id}`} onClick={(event) => { if (navigable && shouldNavigatePostCard(event.target) && !window.getSelection()?.toString()) router.push(postLink(post)); }} className="scroll-mt-6 rounded-2xl border border-[#dce5df] bg-white p-5 shadow-sm">{navigable && <div className="mb-3"><TopicLabels links={post.post_topics ?? []} /></div>}<div className="mb-2 flex flex-wrap items-start justify-between gap-3 text-sm"><div className="flex min-w-0 flex-wrap items-center gap-2"><span className="font-semibold">{post.profiles?.display_name ?? "メンバー"}</span>{post.profiles?.role === "admin" && <span className="text-xs text-[#3460fb]">管理者</span>}<ImportanceBadge importance={post.importance} /><ContentStatusBadge deleted={Boolean(post.is_deleted)} hidden={Boolean(post.is_hidden)} /></div><div className="flex items-center gap-2"><div className="text-right"><Link href={postLink(post)}><time className="block text-xs text-[#71847b]">{formatContentDate(post.created_at)}</time></Link>{post.updated_at && <time className="mt-0.5 block text-[11px] text-[#9aa9a1]">編集済み {formatContentDate(post.updated_at)}</time>}</div><PostMenu post={post} controls={controls} /></div></div><p className="min-w-0 max-w-full whitespace-pre-wrap leading-7 text-[#30463b]"><LinkedText text={post.body} /></p><TagLabels tags={post.tags} /><PostEngagement post={post} controls={controls} />{images.length > 0 && <div data-no-post-navigation className="mt-4 flex flex-wrap items-start gap-3">{images.map((image, index) => <div key={image.id} className="relative max-w-full overflow-hidden rounded-xl bg-[#eef3f0]">{imageUrls[image.id] ? <button type="button" aria-label="画像を拡大表示" className="block cursor-zoom-in" onClick={() => onOpenLightbox(images, index)}><img src={imageUrls[image.id]} alt="投稿に添付された画像" className="max-h-[280px] max-w-full w-auto object-contain sm:max-w-[360px]" /></button> : <div className="h-40 w-40 animate-pulse" />}</div>)}</div>}{navigable ? null : <div data-no-post-navigation className="mt-5 border-t border-[#e4ebe6] pt-4"><h3 className="text-sm font-semibold">会話（{post.conversationCount ?? 0}）</h3><div className="mt-3 space-y-3">{post.comments.filter((comment) => isAdmin || !comment.is_deleted).map((comment) => { const commentInactive = Boolean(inactive || comment.is_deleted || comment.is_hidden); if (comment.is_hidden && !canModerate) return <div id={`comment-${comment.id}`} key={comment.id} className="scroll-mt-6 rounded-xl border border-[#cbd2cf] bg-[#edf0ef] p-3 text-sm text-[#66756f]"><div className="flex items-center gap-2"><EyeOff aria-hidden="true" size={16} /><p>このコメントは運営者により非表示になっています。</p></div><ReplyThread comment={comment} /></div>; return <div id={`comment-${comment.id}`} key={comment.id} className={`min-w-0 scroll-mt-6 rounded-xl border p-3 text-sm ${comment.is_deleted || comment.is_hidden ? "border-[#cbd2cf] bg-[#edf0ef]" : "border-[#e4ebe6] bg-white"}`}><div className="flex flex-wrap justify-between gap-3"><div className="flex min-w-0 flex-wrap items-center gap-2"><span className="font-semibold">{comment.profiles?.display_name ?? "メンバー"}</span><ContentStatusBadge deleted={Boolean(comment.is_deleted)} hidden={Boolean(comment.is_hidden)} /></div><span className="flex gap-2 text-xs text-[#71847b]"><span className="text-right"><time className="block">{formatContentDate(comment.created_at)}</time>{comment.updated_at && <time className="mt-0.5 block text-[11px] text-[#9aa9a1]">編集済み {formatContentDate(comment.updated_at)}</time>}</span><CommentMenu comment={comment} controls={{ ...controls, parentInactive: inactive }} /></span></div><p className="mt-1 whitespace-pre-wrap leading-6"><LinkedText text={comment.body} /></p><CommentPhotos images={comment.comment_images ?? []} imageUrls={imageUrls} onOpen={onOpenLightbox} />{!commentInactive && <HelpfulButton count={comment.helpfulCount ?? 0} active={Boolean(comment.helpfulByCurrentUser)} disabled={busy} onClick={() => void onToggleCommentHelpful(comment)} />}<ReplyThread comment={comment} /></div>; })}</div>{!inactive && <CommentComposer client={supabase} userId={user.id} postId={post.id} busy={busy} onSaved={controls.onCommentCreated} />}</div>}</article>;
}

function PostEngagement({ post, controls }: { post: Post; controls: PostControls }) {
  const inactive = Boolean(post.is_deleted || post.is_hidden || controls.parentInactive);
  const internal = controls.user?.role === "member" || controls.user?.role === "admin";
  return <div data-no-post-navigation className="mt-3 flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
    {!inactive && <div className="inline-flex items-center gap-3"><HelpfulButton count={post.helpfulCount ?? 0} active={Boolean(post.helpfulByCurrentUser)} disabled={controls.busy} onClick={() => void controls.onToggleHelpful(post)} /><ConversationCount post={post} /></div>}
    {(internal || !inactive) && <div className="inline-flex flex-wrap items-center gap-3 text-xs text-[#71847b]" aria-label="閲覧指標">
      <span className="inline-flex items-center gap-1" aria-label={`表示回数 ${post.viewCount ?? "未取得"}`} title="表示回数"><ChartNoAxesColumn aria-hidden="true" size={14} />{post.viewCount === undefined ? "—" : post.viewCount.toLocaleString("ja-JP")}</span>
      {internal && <span className="inline-flex items-center gap-1" aria-label={`詳細閲覧数 ${post.detailViewCount ?? "未取得"}`} title="詳細閲覧数"><Eye aria-hidden="true" size={14} />{post.detailViewCount === undefined ? "—" : post.detailViewCount.toLocaleString("ja-JP")}</span>}
    </div>}
  </div>;
}

function CommentPhotos({ images, imageUrls, onOpen }: { images: ImageRecord[]; imageUrls: Record<string, string>; onOpen: (images: ImageRecord[], index: number) => void }) {
  if (!images.length) return null;
  return <div data-no-post-navigation className="mt-3 flex min-w-0 flex-wrap gap-2">{images.map((image, index) => <button key={image.id} type="button" aria-label="コメント画像を拡大表示" onClick={() => onOpen(images, index)} className="h-28 w-32 max-w-full overflow-hidden rounded-xl border border-[#dce5df] bg-white">
    {imageUrls[image.id] ? <img src={imageUrls[image.id]} alt="コメントに添付された写真" className="h-full w-full object-contain" /> : <span className="block h-full w-full animate-pulse bg-[#eef3f0]" />}
  </button>)}</div>;
}

function ConversationCount({ post }: { post: Post }) { return <span aria-label={`会話数 ${post.conversationCount ?? 0}`} className="inline-flex items-center gap-1 text-sm text-[#537064]"><MessageCircle aria-hidden="true" size={16} />{post.conversationCount ?? 0}</span>; }

function shouldNavigatePostCard(target: EventTarget | null) {
  return target instanceof Element && !target.closest('a, button, input, textarea, select, form, [role="menu"], [data-no-post-navigation]');
}

function postLink(post: Pick<Post, "id">) { return `/posts/${post.id}`; }
function commentLink(comment: Pick<Comment, "id" | "post_id">) { return `/posts/${comment.post_id}#comment-${comment.id}`; }

function PostMenu({ post, controls }: { post: Post; controls: PostControls }) {
  const admin = controls.user.role === "admin";
  const moderate = controls.user.role === "member" || admin;
  const owner = post.author_id === controls.user.id;
  const deleted = Boolean(post.is_deleted || post.deleted_at);
  const hidden = Boolean(post.is_hidden || post.hidden_at);
  const editable = !deleted && !hidden && !controls.parentInactive && (owner || admin);
  const href = postLink(post);
  const items: ContentAction[] = [];
  if (moderate && !deleted && !hidden && !controls.parentInactive) items.push({ label: post.importance === "important" ? "重要を解除" : "重要にする", run: () => controls.onChangeImportance(post) });
  if (editable) items.push({ label: "編集", run: () => controls.onEdit(post) });
  if ((owner || moderate) && !deleted && !hidden && !controls.parentInactive) items.push({ label: "関連トピックを編集", run: () => controls.onChangeTopic(post) });
  if ((owner || moderate) && !deleted && !hidden && !controls.parentInactive) items.push({ label: "関連タグを編集", run: () => controls.onChangeTags(post) });
  items.push({ label: "リンクをコピー", run: () => controls.onCopy(href) });
  if (moderate && !deleted && !controls.parentInactive) items.push({ label: hidden ? "運営非表示を解除" : "運営非表示にする", separator: true, run: () => controls.onModerate("post", post.id, hidden) });
  if (!deleted && !controls.parentInactive && (admin || (owner && (!hidden || moderate)))) items.push({ label: "削除", separator: !moderate, destructive: true, run: () => controls.onDelete(post) });
  return <ContentActionsMenu label="投稿の操作" items={items} busy={controls.busy} />;
}

function CommentMenu({ comment, controls }: { comment: Comment; controls: PostControls }) {
  const admin = controls.user.role === "admin";
  const moderate = controls.user.role === "member" || admin;
  const owner = comment.author_id === controls.user.id;
  const deleted = Boolean(comment.is_deleted || comment.deleted_at);
  const hidden = Boolean(comment.is_hidden || comment.hidden_at);
  const items: ContentAction[] = [];
  if (!deleted && !hidden && !controls.parentInactive && (owner || admin)) items.push({ label: "編集", run: () => controls.onEditComment(comment) });
  const href = commentLink(comment);
  items.push({ label: "リンクをコピー", run: () => controls.onCopy(href) });
  if (moderate && !deleted && !controls.parentInactive) items.push({ label: hidden ? "運営非表示を解除" : "運営非表示にする", separator: true, run: () => controls.onModerate("comment", comment.id, hidden) });
  if (!deleted && !controls.parentInactive && (admin || (owner && (!hidden || moderate)))) items.push({ label: "削除", separator: !moderate, destructive: true, run: () => controls.onDeleteComment(comment) });
  return <ContentActionsMenu label="コメントの操作" items={items} busy={controls.busy} />;
}

function PostTopicDialog({ post, topics, retainedCount, topicIds, onChange, loading, error, close, submit, busy }: { post: Post; topics: ComposerTopic[]; retainedCount: number; topicIds: string[]; onChange: (ids: string[]) => void; loading: boolean; error: string | null; close: () => void; submit: (event: FormEvent<HTMLFormElement>) => void; busy: boolean }) {
  return <Modal close={close}><h2 className="text-xl font-bold">関連トピックを編集</h2><p className="mt-2 line-clamp-2 text-sm text-[#537064]"><LinkedText text={post.body} /></p><form onSubmit={submit} className="mt-5 space-y-4"><TopicSelector topics={topics} selected={topicIds} retainedCount={retainedCount} onChange={onChange} disabled={busy || loading || Boolean(error)} />{loading && <p className="text-sm text-[#537064]">読み込み中…</p>}{error && <p role="alert" className="text-sm text-red-700">{error}</p>}<div className="flex gap-3"><button type="button" disabled={busy} className="flex-1 rounded-xl border border-[#cbd9d0] p-3 text-sm" onClick={close}>キャンセル</button><button disabled={busy || loading || Boolean(error) || new Set(topicIds).size + retainedCount > MAX_RELATED_TOPICS} className="flex-1 rounded-xl bg-[#3460fb] p-3 text-sm font-semibold text-white">{busy ? "保存中…" : "保存する"}</button></div></form></Modal>;
}

function PostComposer({ tagPicker, topics, topicIds, onTopicChange, topicsLoading, topicsError, close, submit, busy, imageInputRef, selectedImages, addSelectedImages, removeSelectedImage }: { tagPicker: React.ReactNode; topics: ComposerTopic[]; topicIds: string[]; onTopicChange: (ids: string[]) => void; topicsLoading: boolean; topicsError: string | null; close: () => void; submit: (event: FormEvent<HTMLFormElement>) => void; busy: boolean; imageInputRef: React.RefObject<HTMLInputElement | null>; selectedImages: SelectedImage[]; addSelectedImages: (event: ChangeEvent<HTMLInputElement>) => void; removeSelectedImage: (previewUrl: string) => void }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState<{ top: number; height: number } | null>(null);
  useEffect(() => {
    const visualViewport = window.visualViewport;
    if (!visualViewport) return;
    const update = () => setViewport({ top: visualViewport.offsetTop, height: visualViewport.height });
    const frame = window.requestAnimationFrame(update);
    visualViewport.addEventListener("resize", update);
    visualViewport.addEventListener("scroll", update);
    return () => { window.cancelAnimationFrame(frame); visualViewport.removeEventListener("resize", update); visualViewport.removeEventListener("scroll", update); };
  }, []);
  useEffect(() => { const previousOverflow = document.body.style.overflow; document.body.style.overflow = "hidden"; const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") close(); if (event.key === "Tab") { const elements = dialogRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled)'); if (!elements?.length) return; const first = elements[0]; const last = elements[elements.length - 1]; if (event.shiftKey && (document.activeElement === first || !dialogRef.current?.contains(document.activeElement))) { event.preventDefault(); last.focus(); } else if (!event.shiftKey && (document.activeElement === last || !dialogRef.current?.contains(document.activeElement))) { event.preventDefault(); first.focus(); } } }; window.addEventListener("keydown", onKeyDown); return () => { document.body.style.overflow = previousOverflow; window.removeEventListener("keydown", onKeyDown); }; }, [close]); return <div style={viewport ? { top: viewport.top, height: viewport.height, bottom: "auto" } : undefined} className="fixed inset-0 z-40 flex items-end bg-[#16251f]/40" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}><div ref={dialogRef} style={viewport ? { maxHeight: viewport.height * 0.9 } : undefined} role="dialog" aria-modal="true" aria-labelledby="post-composer-title" className="max-h-[90dvh] w-full overflow-y-auto rounded-t-3xl bg-white px-5 pt-5 shadow-2xl sm:mx-auto sm:mb-8 sm:max-w-2xl sm:rounded-3xl"><div className="flex items-center justify-between"><h2 id="post-composer-title" className="text-xl font-bold">新しい投稿</h2><button type="button" aria-label="閉じる" onClick={close} disabled={busy} className="text-[#537064]"><X aria-hidden="true" size={22} /></button></div><form className="mt-4" onSubmit={submit}><textarea autoFocus name="body" required maxLength={5000} rows={5} placeholder="共有したいこと、質問、補足などを書いてください" className="w-full rounded-xl border border-[#cbd9d0] p-3 text-sm" /><div className="mt-3"><input ref={imageInputRef} type="file" accept="image/*" multiple className="hidden" onChange={addSelectedImages} /><div className="flex flex-wrap items-center gap-3"><button type="button" className="inline-flex items-center gap-1.5 rounded-xl border border-[#cbd9d0] px-3 py-2 text-sm font-semibold text-[#3460fb]" onClick={() => imageInputRef.current?.click()} disabled={busy || selectedImages.length >= MAX_IMAGE_COUNT}><ImagePlus aria-hidden="true" size={16} />写真を追加</button><span className="text-xs text-[#71847b]">最大{MAX_IMAGE_COUNT}枚（{selectedImages.length}枚選択中）</span></div>{selectedImages.length > 0 && <div className="mt-3 flex flex-wrap gap-3">{selectedImages.map((image) => <div key={image.previewUrl} className="relative flex h-[120px] w-[160px] items-center justify-center overflow-hidden rounded-xl border border-[#dce5df] bg-[#eef3f0]"><img src={image.previewUrl} alt="投稿前の画像プレビュー" className="max-h-full max-w-full object-contain" /><button type="button" className="absolute right-1 top-1 rounded bg-white/90 px-2 py-1 text-xs text-red-700" disabled={busy} onClick={() => removeSelectedImage(image.previewUrl)}>削除</button></div>)}</div>}</div><div className="mt-5"><TopicSelector topics={topics} selected={topicIds} onChange={onTopicChange} disabled={busy || topicsLoading || Boolean(topicsError)} />{topicsError && <p role="alert" className="mt-2 text-sm text-red-700">{topicsError}</p>}{!topicsLoading && !topicsError && !topics.length && <p className="mt-2 text-sm text-[#537064]">トピックがなくても投稿できます。</p>}</div><div className="mt-5">{tagPicker}</div><div className="sticky bottom-0 -mx-5 mt-5 flex gap-3 border-t border-[#e4ebe6] bg-white px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-3"><button type="button" className="flex-1 rounded-xl border border-[#cbd9d0] px-4 py-3 text-sm font-semibold" onClick={close} disabled={busy}>キャンセル</button><button disabled={busy || (topicIds.length > 0 && (topicsLoading || Boolean(topicsError)))} className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#3460fb] px-4 py-3 text-sm font-semibold text-white"><Plus aria-hidden="true" size={16} />{busy ? "投稿中…" : "投稿する"}</button></div></form></div></div>; }
function PostDialog({ post, imageUrls, imagesToDelete, editingImages, imageInputRef, addImages, removeImage, toggleImageDeletion, close, submit, busy }: { post: Post; imageUrls: Record<string, string>; imagesToDelete: string[]; editingImages: SelectedImage[]; imageInputRef: React.RefObject<HTMLInputElement | null>; addImages: (event: ChangeEvent<HTMLInputElement>) => void; removeImage: (previewUrl: string) => void; toggleImageDeletion: (id: string) => void; close: () => void; submit: (event: FormEvent<HTMLFormElement>) => void; busy: boolean }) { const remainingExisting = (post.post_images ?? []).filter((image) => !imagesToDelete.includes(image.id)).length; const imageCount = remainingExisting + editingImages.length; return <Modal close={close}><h2 className="text-xl font-bold">投稿を編集</h2><form className="mt-5 space-y-4" onSubmit={submit}><textarea name="body" required maxLength={5000} rows={6} defaultValue={post.body} className="w-full rounded-xl border border-[#cbd9d0] p-3 text-sm" /><div><h3 className="text-sm font-semibold">現在の画像</h3>{(post.post_images ?? []).length > 0 ? <div className="mt-3 flex flex-wrap gap-3">{post.post_images?.map((image) => { const markedForDeletion = imagesToDelete.includes(image.id); return <div key={image.id} className={`relative flex h-24 w-32 items-center justify-center overflow-hidden rounded-xl border bg-[#eef3f0] ${markedForDeletion ? "border-red-200 opacity-50" : "border-[#dce5df]"}`}>{imageUrls[image.id] ? <img src={imageUrls[image.id]} alt="現在添付されている画像" className="max-h-full max-w-full object-contain" /> : <div className="h-full w-full animate-pulse" />}{markedForDeletion && <span className="absolute bottom-1 left-1 rounded bg-white/90 px-1.5 py-0.5 text-xs text-red-700">削除予定</span>}<button type="button" aria-label={markedForDeletion ? "画像の削除予定を取り消す" : "画像を削除予定にする"} className="absolute right-1 top-1 rounded bg-white/90 p-1 text-red-700" onClick={() => toggleImageDeletion(image.id)} disabled={busy}><X aria-hidden="true" size={15} /></button></div>; })}</div> : <p className="mt-2 text-sm text-[#71847b]">添付画像はありません。</p>}</div><div><input ref={imageInputRef} type="file" accept="image/*" multiple className="hidden" onChange={addImages} /><div className="flex flex-wrap items-center gap-3"><button type="button" className="inline-flex items-center gap-1.5 rounded-xl border border-[#cbd9d0] px-3 py-2 text-sm font-semibold text-[#3460fb]" onClick={() => imageInputRef.current?.click()} disabled={busy || imageCount >= MAX_IMAGE_COUNT}><ImagePlus aria-hidden="true" size={16} />写真を追加</button><span className="text-xs text-[#71847b]">最大{MAX_IMAGE_COUNT}枚（保存後{imageCount}枚）</span></div>{editingImages.length > 0 && <div className="mt-3 flex flex-wrap gap-3">{editingImages.map((image) => <div key={image.previewUrl} className="relative flex h-24 w-32 items-center justify-center overflow-hidden rounded-xl border border-[#dce5df] bg-[#eef3f0]"><img src={image.previewUrl} alt="追加予定の画像" className="max-h-full max-w-full object-contain" /><button type="button" aria-label="追加予定の画像を取り消す" className="absolute right-1 top-1 rounded bg-white/90 p-1 text-red-700" onClick={() => removeImage(image.previewUrl)} disabled={busy}><X aria-hidden="true" size={15} /></button></div>)}</div>}</div><div className="flex gap-3"><button type="button" className="flex-1 rounded-xl border border-[#cbd9d0] px-4 py-3 text-sm font-semibold" onClick={close} disabled={busy}>キャンセル</button><button disabled={busy} className="flex-1 rounded-xl bg-[#3460fb] px-4 py-3 text-sm font-semibold text-white">{busy ? "保存中…" : "保存する"}</button></div></form></Modal>; }
function ImageLightbox({ images, index, imageUrls, close, setIndex }: { images: ImageRecord[]; index: number; imageUrls: Record<string, string>; close: () => void; setIndex: (index: number) => void }) { const image = images[index]; useEffect(() => { const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") close(); if (event.key === "ArrowLeft" && images.length > 1) setIndex((index - 1 + images.length) % images.length); if (event.key === "ArrowRight" && images.length > 1) setIndex((index + 1) % images.length); }; window.addEventListener("keydown", onKeyDown); return () => window.removeEventListener("keydown", onKeyDown); }, [close, images.length, index, setIndex]); if (!image) return null; const previous = () => setIndex((index - 1 + images.length) % images.length); const next = () => setIndex((index + 1) % images.length); return <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-700/70 p-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))]" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}><div className="relative flex h-full w-full max-w-6xl items-center justify-center" onMouseDown={(event) => event.stopPropagation()}>{imageUrls[image.id] ? <img src={imageUrls[image.id]} alt="拡大表示された投稿画像" className="max-h-full max-w-full object-contain" /> : <div className="h-40 w-40 animate-pulse rounded-xl bg-white/20" />}<button type="button" aria-label="閉じる" className="absolute right-0 top-0 rounded-full bg-white/90 p-2 text-[#16251f]" onClick={close}><X aria-hidden="true" size={20} /></button>{images.length > 1 && <><button type="button" aria-label="前の画像" className="absolute left-0 rounded-full bg-white/90 p-2 text-[#16251f]" onClick={previous}><ChevronLeft aria-hidden="true" size={24} /></button><button type="button" aria-label="次の画像" className="absolute right-0 rounded-full bg-white/90 p-2 text-[#16251f]" onClick={next}><ChevronRight aria-hidden="true" size={24} /></button><p className="absolute bottom-0 rounded-full bg-black/50 px-3 py-1 text-sm text-white">{index + 1} / {images.length}</p></>}</div></div>; }
function CommentDialog({ comment, close, submit, busy }: { comment: Comment; close: () => void; submit: (event: FormEvent<HTMLFormElement>) => Promise<boolean>; busy: boolean }) { return <Modal close={close}><h2 className="text-xl font-bold">コメントを編集</h2><ConversationForm initial={comment.body} label="コメントを編集" editing busy={busy} submit={submit} cancel={close} /></Modal>; }
function Modal({ children, close }: { children: React.ReactNode; close: () => void }) { return <div className="fixed inset-0 z-20 grid place-items-center bg-[#16251f]/40 p-5"><div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl"><button aria-label="閉じる" onClick={close} className="float-right text-[#537064]"><X aria-hidden="true" size={22} /></button>{children}</div></div>; }
function AuthScreen({ mode, setMode, submit, busy }: { mode: "signIn" | "signUp"; setMode: (mode: "signIn" | "signUp") => void; submit: (event: FormEvent<HTMLFormElement>) => void; busy: boolean }) { return <main className="grid min-h-screen place-items-center bg-[#f6f8f7] p-5"><div className="w-full max-w-md rounded-2xl border border-[#dce5df] bg-white p-7 shadow-[0_12px_30px_rgba(22,37,31,0.08)] sm:p-8"><p className="text-sm font-semibold text-[#3460fb]">ShareBoard</p><h1 className="mt-2 text-2xl font-bold">{mode === "signUp" ? "アカウントを作成" : "ログイン"}</h1><p className="mt-2 text-sm leading-6 text-[#537064]">ログインすると内容を閲覧できます</p><form className="mt-6 space-y-3" onSubmit={submit}>{mode === "signUp" && <input name="display_name" required maxLength={30} placeholder="表示名" className="w-full rounded-xl border border-[#cbd9d0] p-3" />}<input name="email" type="email" required placeholder="メールアドレス" className="w-full rounded-xl border border-[#cbd9d0] p-3" /><input name="password" type="password" required minLength={6} placeholder="パスワード" className="w-full rounded-xl border border-[#cbd9d0] p-3" /><button disabled={busy} className="w-full rounded-xl bg-[#3460fb] p-3 font-semibold text-white">{mode === "signUp" ? "登録する" : "ログイン"}</button></form><button className="mt-4 text-sm text-[#3460fb]" onClick={() => setMode(mode === "signUp" ? "signIn" : "signUp")}>{mode === "signUp" ? "ログインへ" : "アカウントを作成"}</button></div></main>; }
function Notice({ text, close }: { text: string; close: () => void }) { return <div className="fixed bottom-5 left-1/2 z-50 flex items-center rounded-full bg-[#16251f] px-5 py-3 text-sm text-white">{text}<button aria-label="閉じる" onClick={close} className="ml-3"><X aria-hidden="true" size={16} /></button></div>; }
function Empty({ text }: { text: string }) { return <div className="rounded-2xl border border-dashed border-[#cbd9d0] bg-white p-8 text-center text-sm text-[#71847b]">{text}</div>; }
function Loading() { return <main className="grid min-h-screen place-items-center bg-[#f6f8f7] text-sm text-[#537064]">読み込み中…</main>; }
function Setup() { return <main className="grid min-h-screen place-items-center bg-[#f6f8f7] p-6"><div className="rounded-2xl bg-white p-8 shadow-sm"><h1 className="text-2xl font-bold">Supabase を接続してください</h1></div></main>; }
function formatDate(value: string) { return formatContentDate(value); }
function formatContentDate(value: string) { const date = new Date(value); const now = new Date(); const options: Intl.DateTimeFormatOptions = date.getFullYear() === now.getFullYear() ? { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false } : { year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }; return new Intl.DateTimeFormat("ja-JP", options).format(date).replace(/\s/g, " "); }
function TopicDialog({ mode, topic, close, submit, busy }: { mode: "create" | "edit"; topic: Topic | null; close: () => void; submit: (event: FormEvent<HTMLFormElement>) => void; busy: boolean }) { return <Modal close={close}><h2 className="text-xl font-bold">{mode === "create" ? "トピックを作成" : "トピックを編集"}</h2><form className="mt-5 space-y-3" onSubmit={submit}><input name="title" required minLength={1} maxLength={100} defaultValue={mode === "edit" ? topic?.title : ""} placeholder="トピック名" className="w-full rounded-xl border border-[#cbd9d0] p-3 text-sm" /><textarea name="description" maxLength={280} rows={3} defaultValue={mode === "edit" ? topic?.description ?? "" : ""} placeholder="説明（任意）" className="w-full rounded-xl border border-[#cbd9d0] p-3 text-sm" /><button disabled={busy} className="w-full rounded-xl bg-[#3460fb] p-3 text-sm font-semibold text-white">{mode === "create" ? "作成する" : "保存する"}</button></form></Modal>; }
function HelpfulButton({ count, active, disabled, onClick }: { count: number; active: boolean; disabled: boolean; onClick: () => void }) { if (count < 0) return null; return <button type="button" disabled={disabled} className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition disabled:opacity-50 ${active ? "border-[#3460fb] bg-[#eef1ff] text-[#3460fb]" : "border-[#cbd9d0] text-[#537064] hover:border-[#9fb4ff]"}`} aria-pressed={active} onClick={onClick}><ThumbsUp aria-hidden="true" size={14} fill={active ? "currentColor" : "none"} />役に立った {count}</button>; }

function usePostViewObserver(postId: string, onVisible: (id: string) => void) { const ref = useRef<HTMLElement>(null); const recorded = useRef(false); useEffect(() => { const element = ref.current; if (!element || recorded.current) return; const observer = new IntersectionObserver((entries) => { const entry = entries[0]; if (entry?.isIntersecting && entry.intersectionRatio >= 0.5) { recorded.current = true; observer.disconnect(); onVisible(postId); } }, { threshold: 0.5 }); observer.observe(element); return () => observer.disconnect(); }, [postId, onVisible]); return ref; }
function ViewCount({ count }: { count: number }) { if (count < 0) return null; return <span className="inline-flex items-center gap-1 text-xs text-[#71847b]" aria-label={`表示回数 ${count}`}><ChartNoAxesColumn aria-hidden="true" size={14} />{count}</span>; }
function ContentStatusBadge({ deleted, hidden }: { deleted: boolean; hidden: boolean }) { if (!deleted && !hidden) return null; return <span data-content-status="inactive" className="inline-flex flex-wrap items-center gap-1" aria-label={`${deleted ? "削除済み" : ""}${deleted && hidden ? "、" : ""}${hidden ? "非表示" : ""}`}>{deleted && <span className="rounded bg-red-600 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white">削除済み</span>}{hidden && <span className="rounded bg-[#68756f] px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white">非表示</span>}</span>; }


function TopicLabels({ links }: { links: PostTopicLink[] }) {
  const topics = links.flatMap((link) => link.topics && !link.topics.deleted_at ? [link.topics] : []);
  return <div className="flex min-w-0 flex-wrap gap-1.5 text-xs">{topics.length ? topics.map((topic) => <Link key={topic.id} href={`/topics/${topic.id}`} onClick={(event) => event.stopPropagation()} className="max-w-full rounded-md bg-[#eef1ff] px-2 py-1 text-[#3460fb] [overflow-wrap:anywhere] hover:underline">{topic.title}</Link>) : <span className="text-[#71847b]">関連Topicなし</span>}</div>;
}

function TopicSelector({ topics, selected, onChange, disabled, retainedCount = 0 }: { topics: ComposerTopic[]; selected: string[]; onChange: (ids: string[]) => void; disabled: boolean; retainedCount?: number }) {
  const selectedIds = Array.from(new Set(selected));
  const count = selectedIds.length + retainedCount;
  const atLimit = count >= MAX_RELATED_TOPICS;
  const limitMessage = "関連トピックは最大3件まで設定できます";
  return <fieldset disabled={disabled} className="min-w-0">
    <legend className="mb-2 text-sm font-semibold">関連トピック（任意・最大3件）</legend>
    <p aria-live="polite" className="mb-2 text-sm text-[#537064]">現在 {count} / {MAX_RELATED_TOPICS}</p>
    <div className="max-h-48 space-y-1 overflow-y-auto rounded-xl border border-[#cbd9d0] p-2">{topics.map((topic) => {
      const checked = selectedIds.includes(topic.id);
      const blocked = !checked && atLimit;
      return <label key={topic.id} title={blocked ? limitMessage : undefined} className={`flex min-w-0 items-start gap-2 rounded-lg p-2 text-sm ${blocked ? "cursor-not-allowed opacity-50" : "hover:bg-[#f6f8f7]"}`}>
        <input type="checkbox" className="mt-0.5 shrink-0" checked={checked} disabled={disabled || blocked} onChange={(event) => {
          if (event.target.checked) {
            if (blocked) return;
            onChange(Array.from(new Set([...selectedIds, topic.id])));
          } else onChange(selectedIds.filter((id) => id !== topic.id));
        }} /><span className="min-w-0 [overflow-wrap:anywhere]">{topic.title}</span>
      </label>;
    })}{!topics.length && <p className="p-2 text-sm text-[#71847b]">選択できるトピックはありません。</p>}</div>
    <p className="mt-1 text-xs text-[#71847b]">{atLimit ? limitMessage : "選択しなくても投稿できます。"}</p>
    {retainedCount > 0 && <p className="mt-1 text-xs text-[#71847b]">削除済みTopicとの保持中の関連{retainedCount}件を含みます。</p>}
  </fieldset>;
}
