import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { AccessibilityInfo, AppState, BackHandler, Platform } from "react-native";
import type { DemoUser } from "@demo/contracts";
import { SessionStore } from "../lib/session";
import { backRoute, pushRoute } from "../lib/routes";

export type { DemoUser } from "@demo/contracts";
export type MobileRoute =
  | { name: "catalogue" } | { name: "listing"; id: string } | { name: "create"; id?: string }
  | { name: "account" } | { name: "login" } | { name: "request"; id: string }
  | { name: "requests"; tab?: "incoming" | "outgoing" | "bookings" | "history" }
  | { name: "my-listings" } | { name: "demand" }
  | { name: "wanted"; query?: string; city?: string; searchSource?: "traditional" | "ai-search"; category?: string; startDate?: string; endDate?: string }
  | { name: "about" } | { name: "tests" };
export interface AppContextValue {
  user: DemoUser | null; sessionLoading: boolean; refreshSession(): Promise<void>;
  signIn(email: string, password: string): Promise<void>; signOut(): Promise<void>;
  navigate(route: MobileRoute): void; goBack(): void; route: MobileRoute; revision: number; invalidate(): void;
  notify(message: string): void; toast: string | null;
}
const AppContext = createContext<AppContextValue | null>(null);
export function AppProvider({ children }: { children: ReactNode }) {
  const storeRef = useRef<SessionStore | null>(null);
  if (!storeRef.current) storeRef.current = new SessionStore();
  const store = storeRef.current;
  const { user, sessionLoading, revision } = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const [history, setHistory] = useState<MobileRoute[]>([{ name: "catalogue" }]);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const notify = useCallback((message: string) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast(message);
    if (Platform.OS === "ios") AccessibilityInfo.announceForAccessibility(message);
    toastTimer.current = setTimeout(() => { setToast(null); toastTimer.current = null; }, 3_000);
  }, []);
  useEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current); }, []);
  const signOut = useCallback(async () => {
    setHistory([{ name: "catalogue" }]);
    try { await store.signOut(); notify("Signed out"); }
    catch (error) { notify("Sign-out was not confirmed. The server session may still be active."); throw error; }
  }, [store, notify]);
  const navigate = useCallback((route: MobileRoute) => setHistory(stack => pushRoute(stack, route)), []);
  const goBack = useCallback(() => setHistory(backRoute), []);
  useEffect(() => {
    void store.refreshSession().catch(() => {});
    let previous = AppState.currentState;
    const subscription = AppState.addEventListener("change", state => {
      // iOS image pickers can briefly become inactive. Preserve nonsecret drafts across that.
      if (state === "background") store.suspend();
      if (state === "active" && previous !== "active") void store.refreshSession().catch(() => {});
      previous = state;
    });
    return () => { subscription.remove(); store.suspend(); };
  }, [store]);
  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      if (history.length <= 1) return false;
      goBack(); return true;
    });
    return () => subscription.remove();
  }, [goBack, history.length]);
  return <AppContext.Provider value={{ user, sessionLoading, refreshSession: store.refreshSession, signIn: store.signIn, signOut, navigate, goBack, route: history[history.length - 1], revision, invalidate: store.invalidate, notify, toast }}>{children}</AppContext.Provider>;
}
export function useApp(): AppContextValue {
  const context = useContext(AppContext);
  if (!context) throw new Error("useApp must be used within AppProvider");
  return context;
}
