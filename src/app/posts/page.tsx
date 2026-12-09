import ShareboardApp from "@/app/components/shareboard-app";

export default async function Page({ searchParams }: {
  searchParams: Promise<{ sort?: string; importance?: string }>;
}) {
  const { sort, importance } = await searchParams;
  const sortOrder = sort === "popular" ? "popular" : "newest";
  const importantOnly = importance === "important";
  return <ShareboardApp key={sortOrder + ":" + importantOnly} page="posts" sortOrder={sortOrder} importantOnly={importantOnly} />;
}
