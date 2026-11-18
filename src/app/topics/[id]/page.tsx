import { notFound } from "next/navigation";
import ShareboardApp from "@/app/components/shareboard-app";

export default async function Page({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ sort?: string }>;
}) {
  const [{ id }, { sort }] = await Promise.all([params, searchParams]);
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) notFound();
  const contentId = id.toLowerCase();
  const sortOrder = sort === "popular" ? "popular" : "newest";
  return <ShareboardApp key={contentId + ":" + sortOrder} page="topic" topicId={contentId} sortOrder={sortOrder} />;
}
