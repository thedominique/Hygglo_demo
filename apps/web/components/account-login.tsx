"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { useSession } from "./session-provider";
import { DEMO_ACCOUNTS, errorMessage } from "./account-format";
import { safeReturnTo } from "../lib/market-client";
import styles from "./account-ui.module.css";

export function AccountLogin({ returnTo }: { returnTo?: string }) {
  const target = safeReturnTo(returnTo);
  const router = useRouter();
  const { user, loading, login, logout } = useSession();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  function submit(event: FormEvent) {
    event.preventDefault();
    void signIn(email, password);
  }

  async function signIn(rawEmail: string, rawPassword: string) {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      await login(rawEmail.trim(), rawPassword);
      router.push(target);
    } catch (e) {
      const { status, code } = e as { status?: number; code?: string };
      setError(status === 403 && ["forbidden_origin", "origin_forbidden"].includes(code ?? "")
        ? "Sign-in is unavailable at this website address. Open the configured demo website or ask the demo operator to check its origin settings."
        : status === 401 || status === 400 ? "Email or password is incorrect." : errorMessage(e, "Could not sign in."));
      setPending(false);
    }
  }

  return (
    <main id="main-content" className={styles.page}>
      <div className={styles.head}>
        <h1>Sign in</h1>
        <p>Sign in to book and list items. Browsing the catalogue never needs an account.</p>
      </div>
      <p className={styles.notice}>These are shared fictional demo accounts. Do not enter real personal data; anyone can see what is written here.</p>
      {!loading && user ? (
        <section className={styles.section} aria-live="polite">
          <p>Signed in as <strong>{user.name}</strong> ({user.email}).</p>
          <div className={styles.actions}>
            <Link className="hd-btn hd-btn--primary" href={target}>Continue</Link>
            <button type="button" className="hd-btn hd-btn--outline" onClick={() => { void logout(); }}>Sign out</button>
          </div>
        </section>
      ) : (
        <>
          <section className={styles.section} aria-labelledby="pick">
            <h2 id="pick">Demo accounts</h2>
            <div className={styles.accounts}>
              {DEMO_ACCOUNTS.map((a) => (
                <button key={a.email} type="button" className={styles.account} aria-pressed={email === a.email} disabled={pending}
                  onClick={() => { setEmail(a.email); setPassword(a.password); void signIn(a.email, a.password); }}>
                  <strong>{a.name}</strong><span>{a.email} · owns {a.owns.toLowerCase()}</span>
                </button>
              ))}
            </div>
            <p className={styles.muted}>Choosing an account signs you in at once. Or use the form below.</p>
          </section>
          <form className={styles.form} onSubmit={submit} noValidate>
            {error ? <p role="alert" className={styles.error}>{error}</p> : null}
            <label className="hd-field"><span className="hd-field__label">Email</span>
              <input className="hd-input" type="email" name="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} disabled={pending} />
            </label>
            <label className="hd-field"><span className="hd-field__label">Password</span>
              <input className="hd-input" type="password" name="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} disabled={pending} />
            </label>
            <button className="hd-btn hd-btn--primary" type="submit" disabled={pending || !email.trim() || !password}>{pending ? "Signing in…" : "Sign in"}</button>
          </form>
        </>
      )}
    </main>
  );
}
