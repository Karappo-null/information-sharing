import type { SupabaseClient } from "@supabase/supabase-js";

// Upload first, then atomically create the Comment and image references.
// A failed save cleans up only this attempt's new objects, never existing images.
export async function createCommentWithImages(client: SupabaseClient, userId: string, postId: string, body: string, images: File[]): Promise<void> {
  const paths: string[] = [];
  let submitted = false;
  try {
    for (const image of images) {
      const path = `${userId}/comments/${crypto.randomUUID()}.webp`;
      const { error } = await client.storage.from("post-images").upload(path, image, { contentType: "image/webp", upsert: false });
      if (error) throw new Error("画像をアップロードできませんでした。時間をおいてもう一度試してください。");
      paths.push(path);
    }
    submitted = true;
    const { error } = await client.rpc("create_comment_with_images", { p_post_id: postId, p_body: body.trim(), p_storage_paths: paths });
    if (error) throw new Error("コメントを保存できませんでした。接続・権限と移行SQLの適用状況を確認してください。");
  } catch (error) {
    // Once RPC has been sent, an ambiguous network response may still mean a
    // committed Comment. Preserve files rather than breaking an existing image.
    if (paths.length && !submitted) {
      try {
        await client.storage.from("post-images").remove(paths);
      } catch { /* Preserve objects if cleanup cannot be verified. */ }
    }
    throw error;
  }
}
