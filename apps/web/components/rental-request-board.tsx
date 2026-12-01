"use client";
import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { rentalRequestsResponseSchema, type RentalRequest } from "@demo/contracts";
import { marketRequest } from "../lib/market-client";
import styles from "./rental-request.module.css";

export function RentalRequestCard({ item, unread, role }: { item: RentalRequest; unread?: number; role?: string }) {
  return <article className={styles.card}><h2><Link href={`/requests/${item.id}`}>{item.title}</Link></h2><p>{item.city} · {item.startDate} – {item.endDate}</p><p>{item.description}</p><p className={styles.muted}>Requested by {item.owner.name}{item.category ? ` · ${item.category}` : ""}{role ? ` · ${role}` : ""}</p>{!!unread && <span className={`hd-badge ${styles.badge}`}>{unread} unread {unread === 1 ? "reply" : "replies"}</span>}</article>;
}
export function RentalRequestBoard() {
  const [items, setItems] = useState<RentalRequest[]>([]);
  const [query, setQuery] = useState({ q: "", city: "" });
  const [submitted, setSubmitted] = useState("");
  const [loading, setLoading] = useState(true); const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController(); setLoading(true); setError("");
    marketRequest(`/rental-requests${submitted ? `?${submitted}` : ""}`, { signal: controller.signal }).then((value) => setItems(rentalRequestsResponseSchema.parse(value).items)).catch((err) => { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Could not load requests."); }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [submitted]);
  const search = (event: FormEvent) => { event.preventDefault(); setSubmitted(new URLSearchParams(query).toString()); };
  return <main className={styles.page}><Link href="/">← Browse rentals</Link><h1>What are you looking for?</h1><p>Find a bike, tool or something else through your neighbours. Requests are public.</p><p className={styles.note}>Fictional demo only. Do not post personal information or real contact details.</p><nav className={styles.actions}><Link className="hd-btn hd-btn--primary" href="/requests/new">Post a request</Link></nav><form className={styles.form} onSubmit={search}><label className="hd-field"><span className="hd-field__label">Search requests</span><input className="hd-input" maxLength={100} value={query.q} onChange={(event) => setQuery({ ...query, q: event.target.value })}/></label><label className="hd-field"><span className="hd-field__label">City</span><input className="hd-input" maxLength={100} value={query.city} onChange={(event) => setQuery({ ...query, city: event.target.value })}/></label><button className="hd-btn hd-btn--secondary">Search requests</button></form><div aria-live="polite">{loading && <p>Loading requests…</p>}{error && <p className={styles.error} role="alert">{error}</p>}{!loading && !error && !items.length && <p>No active requests match. You can be the first to post one.</p>}</div><div className={styles.grid} style={{ marginTop: 24 }}>{!loading && !error && items.map((item) => <RentalRequestCard key={item.id} item={item}/>)}</div></main>;
}
