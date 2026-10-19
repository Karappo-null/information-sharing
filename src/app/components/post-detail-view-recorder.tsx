"use client";

import { useEffect } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";

// Mount only after a Post has been loaded on /posts/[id]. Count route visits,
// not mutations, image loads, observer callbacks or ordinary rerenders.
export default function PostDetailViewRecorder({ client, postId, userId, enabled, onRecorded }: {
  client: SupabaseClient; postId: string; userId: string; enabled: boolean; onRecorded?: () => void;
}) {
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void (async () => {
      try {
        const { error } = await client.rpc("record_post_detail_view", { p_post_id: postId });
        if (error && active) console.warn("Post detail view recording failed", { code: error.code });
        // Refetch the authoritative total even when this visit was deduplicated.
        if (!error && active) onRecorded?.();
      } catch {
        if (active) console.warn("Post detail view recording failed");
      }
    })();
    // A visit already sent should still complete if the user leaves quickly.
    // DB deduplication covers remounts, concurrent tabs and StrictMode effects.
    return () => { active = false; };
  }, [client, postId, userId, enabled, onRecorded]);
  return null;
}
