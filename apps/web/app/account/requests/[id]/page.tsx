import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { RequestDetail } from "../../../../components/request-detail";

export const metadata: Metadata = { title: "Request details | Dominique Hygglo Demo", robots: { index: false, follow: false } };
export default async function RequestPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();
  return <RequestDetail id={id.toLowerCase()} />;
}
