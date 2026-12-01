import type { Metadata } from "next";
import { AccountListings } from "../../../components/account-listings";

export const metadata: Metadata = { title: "My listings | Dominique Hygglo Demo", robots: { index: false, follow: false } };

export default function AccountListingsPage() {
  return <AccountListings />;
}
