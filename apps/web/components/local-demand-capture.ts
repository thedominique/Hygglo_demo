"use client";

import { useEffect, useRef } from "react";
import { marketRequest } from "../lib/market-client";
import { DemandSignalCapture, createSignalLedger, EXPECTED_USER_HEADER, demandCandidate, parseSignalResponse, type SearchObservation, type SignalSender } from "../lib/local-demand";

const sendSignal: SignalSender = async (request, expectedUserId, signal) => {
  parseSignalResponse(await marketRequest<unknown>("/demand-signals", {
    method: "POST", body: JSON.stringify(request), signal, headers: { [EXPECTED_USER_HEADER]: expectedUserId },
  }));
};

/** Shared for the page lifetime: remounting the catalogue does not resend a search. */
const pageLedger = createSignalLedger();

/**
 * Records one settled search per account and query, after it stayed unchanged for a moment.
 * Fire-and-forget: it renders nothing, never throws, and never blocks searching.
 */
export function useLocalDemandCapture(observation: SearchObservation, sender: SignalSender = sendSignal): void {
  const capture = useRef<DemandSignalCapture | null>(null);
  const candidate = demandCandidate(observation);
  const key = candidate?.key ?? null;
  const latest = useRef(candidate);
  latest.current = candidate;
  useEffect(() => {
    const instance = new DemandSignalCapture(sender, undefined, undefined, pageLedger);
    capture.current = instance;
    return () => { instance.dispose(); if (capture.current === instance) capture.current = null; };
  }, [sender]);
  useEffect(() => { capture.current?.setIdentity(observation.userId); }, [observation.userId, sender]);
  useEffect(() => { try { capture.current?.observe(latest.current); } catch { /* tracking must never break search */ } }, [key, sender]);
}
