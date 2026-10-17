"use client";

import { useParams } from "next/navigation";
import ShareboardApp from "@/app/components/shareboard-app";

export default function EewDetailPage() {
  const params = useParams<{ id: string }>();
  return <ShareboardApp page="eew-detail" eewId={params.id} />;
}
