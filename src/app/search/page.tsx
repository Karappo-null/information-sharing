import ShareboardApp from "@/app/components/shareboard-app";

export default async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string; tag?: string }> }) {
  const { q, tag } = await searchParams;
  const tagId = typeof tag === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(tag) ? tag.toLowerCase() : "";
  return <ShareboardApp page="search" initialQuery={typeof q === "string" ? q : ""} initialTag={tagId} />;
}
