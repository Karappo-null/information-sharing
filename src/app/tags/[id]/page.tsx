import { notFound } from "next/navigation";
import ShareboardApp from "@/app/components/shareboard-app";

export default async function TagPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) notFound();
  const tagId = id.toLowerCase();
  return <ShareboardApp key={tagId} page="tag" tagId={tagId} />;
}
