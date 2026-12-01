"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { useSession } from "./session-provider";
import { loginHref } from "../lib/market-client";
import { AccountSkeleton } from "./account-skeleton";
import styles from "./account-ui.module.css";

/** Renders children only for a signed-in user; children remount when the user changes. */
/** className is added to the signed-in <main> only, for page-specific layout. */
export function AccountGuard({ returnTo, title, className, children }: { returnTo: string; title: string; className?: string; children: (user: { id: string; name: string; email: string }) => ReactNode }) {
  const { user, loading } = useSession();
  const mainClass = className ? `${styles.page} ${className}` : styles.page;
  if (loading) return <main id="main-content" className={mainClass} style={{ minHeight: "60vh" }}><div style={{ gridArea: "body" }}><AccountSkeleton label="Checking your session…" /></div></main>;
  if (!user) {
    return (
      <main id="main-content" className={styles.page}>
        <div className={styles.head}><h1>{title}</h1><p>Sign in with a demo account to continue. The catalogue stays public.</p></div>
        <div><Link className="hd-btn hd-btn--primary" href={loginHref(returnTo)}>Sign in</Link></div>
      </main>
    );
  }
  return <main id="main-content" className={`${mainClass} ${styles.reveal}`} key={user.id}>{children(user)}</main>;
}
