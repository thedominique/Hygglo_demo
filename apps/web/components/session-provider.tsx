"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { sessionResponseSchema, type DemoUser } from "@demo/contracts";
import { clearPaymentQrSession } from "../lib/payment-qr-cache";
import { marketRequest } from "../lib/market-client";
import { PendingApprovalsProvider } from "./pending-approvals-provider";
import { ToastProvider } from "./toast-provider";

type SessionState = {
  user: DemoUser | null;
  loading: boolean;
  error: string | null;
  login: (email: string, password: string) => Promise<DemoUser>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
};
const SessionContext = createContext<SessionState | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<DemoUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const begin = useCallback(() => {
    // Session rotation can happen away from a listing, even for the same account.
    clearPaymentQrSession();
    controller.current?.abort();
    controller.current = new AbortController();
    generation.current += 1;
    setLoading(true);
    setError(null);
    return { version: generation.current, signal: controller.current.signal };
  }, []);

  const refresh = useCallback(async () => {
    const { version, signal } = begin();
    try {
      const result = sessionResponseSchema.parse(await marketRequest("/auth/session", { signal }));
      if (version === generation.current) setUser(result.user);
    } catch (err) {
      if (!signal.aborted && version === generation.current) {
        setUser(null);
        setError(err instanceof Error ? err.message : "Could not check your sign-in.");
      }
    } finally { if (version === generation.current) setLoading(false); }
  }, [begin]);

  useEffect(() => {
    void refresh();
    return () => { generation.current += 1; controller.current?.abort(); };
  }, [refresh]);

  const login = useCallback(async (email: string, password: string) => {
    const { version, signal } = begin();
    try {
      const result = sessionResponseSchema.parse(await marketRequest("/auth/login", {
        method: "POST", body: JSON.stringify({ email, password }), signal,
      }));
      if (!result.user) throw new Error("Sign-in was not completed.");
      if (version === generation.current) setUser(result.user);
      return result.user;
    } catch (err) {
      if (!signal.aborted && version === generation.current) setError(err instanceof Error ? err.message : "Sign-in failed.");
      throw err;
    } finally { if (version === generation.current) setLoading(false); }
  }, [begin]);

  const logout = useCallback(async () => {
    const { version, signal } = begin();
    try {
      await marketRequest("/auth/logout", { method: "POST", body: "{}", signal });
      if (version === generation.current) setUser(null);
    } catch (err) {
      if (!signal.aborted && version === generation.current) setError(err instanceof Error ? err.message : "Sign-out failed.");
      throw err;
    } finally { if (version === generation.current) setLoading(false); }
  }, [begin]);

  return <SessionContext.Provider value={{ user, loading, error, login, logout, refresh }}><ToastProvider key={user?.id ?? "signed-out"}><PendingApprovalsProvider key={user?.id ?? "signed-out"} userId={user?.id ?? null} enabled={!loading}>{children}</PendingApprovalsProvider></ToastProvider></SessionContext.Provider>;
}

export function useSession(): SessionState {
  const context = useContext(SessionContext);
  if (!context) throw new Error("useSession must be used inside SessionProvider.");
  return context;
}
