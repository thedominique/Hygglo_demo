import { useEffect, useRef, useState } from "react";
import { randomUUID } from "expo-crypto";
import { useApp } from "./state/AppContext";
import { getStored, setStored, removeStored } from "./lib/persistence";
import { marketRequest } from "./lib/market";
import { NativeBookingSession, type BookingScope, type BookingState } from "./lib/native-booking";

/** A new lifecycle for every identity/scope; old async results can only update their own durable key. */
export function useNativeBooking(scope: BookingScope) {
  const { user, sessionLoading, invalidate } = useApp();
  const current = useRef<string | null>(null);
  current.current = sessionLoading ? null : user?.id ?? null;
  const controller = useRef<NativeBookingSession | null>(null);
  const [state, setState] = useState<BookingState>({ loaded: false, busy: false, saved: null, booking: null, error: null, challenge: null, challengeBusy: false, challengeError: null });
  const [instance, setInstance] = useState<NativeBookingSession | null>(null);
  useEffect(() => {
    const session = new NativeBookingSession(scope, { get: getStored, set: setStored, remove: removeStored }, marketRequest, randomUUID, () => current.current === scope.userId);
    controller.current = session; setInstance(session); setState(session.snapshot());
    const unsubscribe = session.subscribe(() => setState(session.snapshot()));
    void session.restore();
    return () => { unsubscribe(); session.dispose(); if (controller.current === session) controller.current = null; };
  }, [scope.userId, scope.listingId, scope.parentId]);
  useEffect(() => {
    if (!state.saved?.bookingId || state.saved.phase !== "frozen" || state.busy || !instance) return;
    const timer = setTimeout(() => { void instance.check(); }, 4000);
    return () => clearTimeout(timer);
  }, [instance, state.saved?.bookingId, state.saved?.phase, state.busy]);
  // Auth epoch only (not data-refresh revisions): any sign-out/session-loading gap ends the login session the
  // phone-page token was minted for, so even a same-account relogin starts without it.
  const authed = !sessionLoading && Boolean(user);
  useEffect(() => { if (!authed) instance?.clearChallenge(); }, [instance, authed]);
  const signature = state.booking ? `${state.booking.id}:${state.booking.status}:${state.booking.paymentStatus}` : null;
  useEffect(() => { if (signature) invalidate(); }, [signature, invalidate]);
  return { state, controller };
}
