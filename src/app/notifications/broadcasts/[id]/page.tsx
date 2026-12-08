import { notFound } from "next/navigation";
import ShareboardApp from "@/app/components/shareboard-app";

export default async function BroadcastPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) notFound();
  return <ShareboardApp key={id} page="broadcast" broadcastId={id.toLowerCase()} />;
}
