"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { sessionResponseSchema } from "@demo/contracts";
import { useSession } from "./session-provider";
import { loginHref, marketRequest, safeReturnTo } from "../lib/market-client";
import styles from "./rental-request.module.css";

export function RentalRequestRegistration({ next }: { next?: string }) {
  const { user, refresh } = useSession(); const router = useRouter();
  const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  const returnTo = safeReturnTo(next);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); if (busy) return;
    const form = new FormData(event.currentTarget); setBusy(true); setError("");
    try {
      const result = sessionResponseSchema.parse(await marketRequest("/auth/register", { method: "POST", body: JSON.stringify({ name: form.get("name"), email: form.get("email"), password: form.get("password") }) }));
      if (!result.user) throw new Error("Account creation was not completed.");
      await refresh(); router.replace(returnTo);
    } catch (err) { setError(err instanceof Error ? err.message : "Could not create account."); }
    finally { setBusy(false); }
  };
  return <main className={styles.page}><Link href="/">← Browse rentals</Link><h1>Create a demo account</h1><p className={styles.note}>This is an independent fictional demo, not Hygglo. Use a fictional name, an address such as friend@demo.example and a password you do not use elsewhere. No verification email is sent. Do not enter real personal information.</p>{user ? <p>You are signed in as {user.name}. <Link href={returnTo}>Continue</Link></p> : <form className={styles.form} onSubmit={submit}><label className="hd-field"><span className="hd-field__label">Fictional display name</span><input className="hd-input" name="name" autoComplete="nickname" required minLength={2} maxLength={80}/></label><label className="hd-field"><span className="hd-field__label">Demo email</span><input className="hd-input" name="email" type="email" autoComplete="username" placeholder="friend@demo.example" required maxLength={254}/></label><label className="hd-field"><span className="hd-field__label">Demo password</span><input className="hd-input" name="password" type="password" autoComplete="new-password" required minLength={10} maxLength={200}/></label><p className={styles.muted}>At least 10 characters. This account can post requests, respond privately, and use the demo marketplace.</p>{error && <p className={styles.error} role="alert">{error}</p>}<button className="hd-btn hd-btn--primary" disabled={busy}>{busy ? "Creating account…" : "Create demo account"}</button><p>Already have an account? <Link href={loginHref(returnTo)}>Sign in</Link>.</p></form>}</main>;
}
