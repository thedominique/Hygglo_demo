import { RentalRequestDetail } from "../../../components/rental-request-detail";
export const metadata = { title: "Rental request | Dominique Demo" };
export default async function RequestPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <RentalRequestDetail id={id}/>;
}
