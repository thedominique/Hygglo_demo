"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { rentalRequestSchema, type RentalRequest } from "@demo/contracts";
import { marketRequest } from "../lib/market-client";
import styles from "./rental-request.module.css";

/** Public wanted-request detail. Private replies are paused: no thread or composer is shown or fetched. */
export function RentalRequestDetail({ id }: { id: string }) {
  const [item, setItem] = useState<RentalRequest | null>(null); const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController(); setLoading(true); setError(""); setItem(null);
    marketRequest(`/rental-requests/${id}`, { signal: controller.signal }).then((value) => setItem(rentalRequestSchema.parse(value))).catch((err) => { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Could not load request."); }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [id]);
  const expired = !!item && item.endDate < new Date().toISOString().slice(0, 10);
  return <main className={styles.page}><Link href="/requests">← All requests</Link>{loading && <p>Loading request…</p>}{error && <p role="alert" className={styles.error}>{error}</p>}{item && <><h1>{item.title}</h1><p>{item.city} · {item.startDate} – {item.endDate}{item.category ? ` · ${item.category}` : ""}</p><p style={{ whiteSpace: "pre-wrap" }}>{item.description}</p><p className={styles.muted}>Requested by {item.owner.name}</p>{expired && <p className={styles.note}>These request dates have passed.</p>}<p className={styles.muted} role="status">Messaging is paused.</p></>}</main>;
}
