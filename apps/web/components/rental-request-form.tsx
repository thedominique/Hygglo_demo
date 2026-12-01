"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import { rentalRequestSchema } from "@demo/contracts";
import { useSession } from "./session-provider";
import { loginHref, marketRequest } from "../lib/market-client";
import styles from "./rental-request.module.css";

export type RentalRequestDefaults = { title?: string; city?: string; category?: string; startDate?: string; endDate?: string; searchSource?: "traditional" | "ai-search" };
export function RentalRequestForm({ defaults = {}, returnTo = "/requests/new" }: { defaults?: RentalRequestDefaults; returnTo?: string }) {
  const { user, loading } = useSession(); const router = useRouter();
  const [values, setValues] = useState({ title: defaults.title?.slice(0, 160) ?? "", description: "", city: defaults.city?.slice(0, 100) ?? "", category: defaults.category?.slice(0, 64) ?? "", startDate: defaults.startDate ?? "", endDate: defaults.endDate ?? "" });
  const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  const retry = useRef<{ payload: string; requestId: string } | null>(null);
  const today = new Date().toISOString().slice(0, 10); const maxDate = new Date(Date.parse(today) + 365 * 86_400_000).toISOString().slice(0, 10);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); if (busy || !user) return;
    setBusy(true); setError("");
    const input = { ...values, category: values.category.trim() || undefined, ...(defaults.searchSource ? { searchSource: defaults.searchSource } : {}) };
    const payload = JSON.stringify(input);
    if (retry.current?.payload !== payload) retry.current = { payload, requestId: crypto.randomUUID() };
    try {
      const result = rentalRequestSchema.parse(await marketRequest("/rental-requests", { method: "POST", body: JSON.stringify({ ...input, requestId: retry.current.requestId }) }));
      router.push(`/requests/${result.id}`);
    } catch (err) { setError(err instanceof Error ? err.message : "Could not post request."); }
    finally { setBusy(false); }
  };
  const field = (key: keyof typeof values, value: string) => setValues((old) => ({ ...old, [key]: value }));
  return <main className={styles.page}><Link href="/requests">← Browse requests</Link><h1>Post a rental-wanted request</h1><p className={styles.note}>Fictional demo only. Your request and display name are public. Do not include personal information or real contact details. Responses stay private.</p>{loading ? <p>Checking sign-in…</p> : !user ? <p><Link href={loginHref(returnTo)}>Sign in</Link> or <Link href={`/register?next=${encodeURIComponent(returnTo)}`}>create a demo account</Link> to post this request.</p> : <form className={styles.form} onSubmit={submit}><label className="hd-field"><span className="hd-field__label">What are you looking for?</span><input className="hd-input" required minLength={5} maxLength={160} placeholder="Looking for a bike" value={values.title} onChange={(event) => field("title", event.target.value)}/></label><label className="hd-field"><span className="hd-field__label">Details</span><textarea className="hd-input" required minLength={10} maxLength={2000} placeholder="What type, size or features would help? Fictional demo details only." value={values.description} onChange={(event) => field("description", event.target.value)}/></label><label className="hd-field"><span className="hd-field__label">City or area</span><input className="hd-input" required minLength={2} maxLength={100} placeholder="Stockholm" value={values.city} onChange={(event) => field("city", event.target.value)}/></label><label className="hd-field"><span className="hd-field__label">Category (optional)</span><input className="hd-input" maxLength={64} placeholder="e.g. transport" value={values.category} onChange={(event) => field("category", event.target.value)}/></label><label className="hd-field"><span className="hd-field__label">From</span><input className="hd-input" required type="date" min={today} max={maxDate} value={values.startDate} onChange={(event) => field("startDate", event.target.value)}/></label><label className="hd-field"><span className="hd-field__label">Through</span><input className="hd-input" required type="date" min={values.startDate || today} max={maxDate} value={values.endDate} onChange={(event) => field("endDate", event.target.value)}/></label><p className={styles.muted}>Choose 1–30 inclusive days within the next year. A response does not confirm availability or make a booking.</p>{error && <p role="alert" className={styles.error}>{error}</p>}<button className="hd-btn hd-btn--primary" disabled={busy}>{busy ? "Posting…" : "Publish request"}</button></form>}</main>;
}
