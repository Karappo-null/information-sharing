"use client";

import { useParams } from "next/navigation";
import ShareboardApp from "@/app/components/shareboard-app";

export default function PostPage() {
  const params = useParams<{ id: string }>();
  return <ShareboardApp page="post" postId={params.id} />;
}
