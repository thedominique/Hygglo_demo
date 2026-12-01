import type { Metadata } from "next";
import { AccountLogin } from "../../components/account-login";
import { firstParam } from "../../components/account-format";

export const metadata: Metadata = { title: "Sign in | Dominique Hygglo Demo", robots: { index: false, follow: false } };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string | string[]; returnTo?: string | string[] }> }) {
  const { next, returnTo } = await searchParams;
  return <AccountLogin returnTo={firstParam(next) ?? firstParam(returnTo)} />;
}
