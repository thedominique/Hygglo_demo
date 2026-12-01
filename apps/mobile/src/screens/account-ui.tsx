import React, { useEffect, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useApp } from "../state/AppContext";
import { useColors } from "../theme";
import { marketRequest } from "../lib/market";
import { accountError } from "../lib/account";
import { performAccountAction } from "../lib/account-action";

export function AccountGate({ children }: { children: (userId: string) => ReactNode }) {
  const { user, sessionLoading, navigate } = useApp();
  if (sessionLoading) return <AccountSkeleton />;
  if (!user) return <AccountPage title="Your account"><Copy>Sign in to manage your demo rentals, listings and wallet.</Copy><Button label="Sign in" onPress={() => navigate({ name: "login" })} /></AccountPage>;
  return <React.Fragment key={user.id}>{children(user.id)}</React.Fragment>;
}
export function AccountPage({ title, children, refreshing, onRefresh }: { title: string; children: ReactNode; refreshing?: boolean; onRefresh?: () => void }) {
  const c = useColors();
  return <ScrollView style={{ flex: 1, backgroundColor: c.paper }} contentContainerStyle={s.page} keyboardShouldPersistTaps="handled">
    <View style={s.heading}><Text accessibilityRole="header" style={[s.title, { color: c.ink }]}>{title}</Text>{onRefresh && <Button label={refreshing ? "Refreshing…" : "Refresh"} quiet disabled={refreshing} onPress={onRefresh} />}</View>
    {children}
    <Copy small>Fictional shared demo accounts. No real money or personal details.</Copy>
  </ScrollView>;
}
export function Card({ title, children }: { title?: string; children: ReactNode }) {
  const c = useColors();
  return <View style={[s.card, { backgroundColor: c.surface, borderColor: c.line }]}>{title && <Text accessibilityRole="header" style={[s.subtitle, { color: c.ink }]}>{title}</Text>}{children}</View>;
}
export function Copy({ children, small, strong, error }: { children: ReactNode; small?: boolean; strong?: boolean; error?: boolean }) {
  const c = useColors();
  return <Text accessibilityRole={error ? "alert" : undefined} style={{ color: error ? c.error : strong ? c.ink : c.muted, fontSize: small ? 13 : 15, lineHeight: small ? 19 : 23, fontWeight: strong ? "600" : "400" }}>{children}</Text>;
}
export function Button({ label, onPress, disabled, quiet, danger }: { label: string; onPress: () => void; disabled?: boolean; quiet?: boolean; danger?: boolean }) {
  const c = useColors();
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled: !!disabled }} disabled={disabled} onPress={onPress} style={({ pressed }) => [s.button, { backgroundColor: quiet ? c.surface : c.primary, borderColor: danger ? c.error : quiet ? c.line : c.primary, opacity: disabled ? 0.45 : pressed ? 0.7 : 1 }]}>
    <Text style={{ color: danger ? (quiet ? c.error : c.onPrimary) : quiet ? c.ink : c.onPrimary, fontSize: 14, fontWeight: "600", textAlign: "center" }}>{label}</Text>
  </Pressable>;
}
export function Actions({ children }: { children: ReactNode }) { return <View style={s.actions}>{children}</View>; }
export function AccountSkeleton() {
  const c = useColors();
  return <View accessibilityLabel="Loading account" accessibilityRole="progressbar" style={[s.page, { flex: 1, backgroundColor: c.paper }]}><ActivityIndicator color={c.muted} />{[140, 220, 180].map((height, i) => <View key={i} style={{ height, borderRadius: 24, backgroundColor: c.line, opacity: 0.35 }} />)}</View>;
}

/** Private response is hidden immediately when its identity or refresh generation changes. */
export function useAccountResource<T>(userId: string, path: string, parse: (raw: unknown) => T, revision = 0) {
  const { user, sessionLoading } = useApp();
  const [state, setState] = useState<{ key: string; data: T | null; error: string | null; loading: boolean }>({ key: "", data: null, error: null, loading: true });
  const [retry, setRetry] = useState(0);
  const key = `${userId}:${path}:${revision}:${retry}`;
  const parseRef = useRef(parse); parseRef.current = parse;
  useEffect(() => {
    const ctl = new AbortController();
    setState({ key, data: null, error: null, loading: true });
    marketRequest(path, { expectedUserId: userId, signal: ctl.signal }).then(raw => {
      const data = parseRef.current(raw);
      if (!ctl.signal.aborted) setState({ key, data, error: null, loading: false });
    }).catch(error => { if (!ctl.signal.aborted) setState({ key, data: null, error: accountError(error), loading: false }); });
    return () => ctl.abort();
  }, [key, path, userId]);
  const visible = !sessionLoading && user?.id === userId && state.key === key;
  return { data: visible ? state.data : null, error: visible ? state.error : null, loading: !visible || state.loading, refresh: () => setRetry(n => n + 1) };
}

export function useAccountAction(userId: string) {
  const { user, sessionLoading, invalidate } = useApp();
  const live = useRef({ id: user?.id, loading: sessionLoading }); live.current = { id: user?.id, loading: sessionLoading };
  const ctl = useRef<AbortController | null>(null);
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = () => live.current.id === userId && !live.current.loading && !ctl.current?.signal.aborted;
  useEffect(() => { ctl.current = new AbortController(); return () => { ctl.current?.abort(); }; }, [userId]);
  const run = async (path: string, method: "POST" | "PUT" | "DELETE" = "POST", body?: unknown, parse?: (value: unknown) => unknown): Promise<boolean> => {
    if (busyRef.current || !alive() || !ctl.current) return false;
    busyRef.current = true; setBusy(true); setError(null);
    try {
      const success = await performAccountAction({ path, method, body, userId, signal: ctl.current.signal, isCurrent: alive, request: marketRequest, parse });
      if (!success) return false;
      invalidate(); return true;
    } catch (failure) { if (alive()) setError(accountError(failure)); return false; }
    finally { busyRef.current = false; if (alive()) setBusy(false); }
  };
  return { busy, error, run, clearError: () => setError(null) };
}

export const s = StyleSheet.create({
  page: { padding: 20, gap: 18, paddingBottom: 40, maxWidth: 760, width: "100%", alignSelf: "center" },
  heading: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12 },
  title: { fontSize: 30, letterSpacing: -1.1, fontWeight: "700" },
  subtitle: { fontSize: 20, letterSpacing: -0.4, fontWeight: "600" },
  card: { borderWidth: 1, borderRadius: 24, padding: 18, gap: 14 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" },
  button: { minHeight: 44, justifyContent: "center", borderWidth: 1, paddingHorizontal: 17, paddingVertical: 11, borderRadius: 999 },
  input: { minHeight: 48, paddingHorizontal: 15, paddingVertical: 12, borderWidth: 1, borderRadius: 15, fontSize: 16 },
});
