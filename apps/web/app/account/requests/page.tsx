import type { Metadata } from "next";
import { AccountRequests } from "../../../components/account-dashboard";

export const metadata: Metadata = { title: "Requests & bookings | Dominique Hygglo Demo", robots: { index: false, follow: false } };

export default function AccountRequestsPage() {
  return <AccountRequests />;
}
