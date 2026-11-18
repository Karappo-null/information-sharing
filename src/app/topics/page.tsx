import ShareboardApp from "@/app/components/shareboard-app";

export default async function Page({ searchParams }: {
  searchParams: Promise<{ sort?: string }>;
}) {
  const { sort } = await searchParams;
  const sortOrder = sort === "popular" ? "popular" : "newest";
  return <ShareboardApp key={sortOrder} page="topics" sortOrder={sortOrder} />;
}
