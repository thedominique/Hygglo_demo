import type { ReactNode } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type StyleProp, type TextInputProps, type ViewStyle } from "react-native";
import { useColors } from "./theme";

export function Screen({ children, scroll = true, style }: { children: ReactNode; scroll?: boolean; style?: StyleProp<ViewStyle> }) {
  const colors = useColors();
  const content = scroll ? <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.content, style]}>{children}</ScrollView> : <View style={[styles.content, { flex: 1 }, style]}>{children}</View>;
  return <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.paper }} behavior={Platform.OS === "ios" ? "padding" : undefined}>{content}</KeyboardAvoidingView>;
}
export function Title({ children }: { children: ReactNode }) { const c = useColors(); return <Text accessibilityRole="header" style={{ color: c.ink, fontSize: 30, fontWeight: "800", letterSpacing: -1 }}>{children}</Text>; }
export function Body({ children, muted = false }: { children: ReactNode; muted?: boolean }) { const c = useColors(); return <Text style={{ color: muted ? c.muted : c.ink, fontSize: 15, lineHeight: 22 }}>{children}</Text>; }
export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) { const c = useColors(); return <View style={[{ backgroundColor: c.surface, borderRadius: 24, padding: 20, gap: 12, borderWidth: 1, borderColor: c.line }, style]}>{children}</View>; }
export const Section = Card;
export function Row({ children }: { children: ReactNode }) { return <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>{children}</View>; }
export function Button({ title, label, children, onPress, disabled = false, loading = false, secondary = false, variant, accessibilityLabel }: { title?: string; label?: string; children?: ReactNode; onPress: () => void; disabled?: boolean; loading?: boolean; secondary?: boolean; variant?: "primary" | "secondary" | "danger"; accessibilityLabel?: string }) {
  const c = useColors(); const outline = secondary || variant === "secondary";
  return <Pressable onPress={onPress} disabled={disabled || loading} accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? title ?? label} accessibilityState={{ disabled: disabled || loading, busy: loading }} style={({ pressed }) => ({ minHeight: 48, paddingVertical: 12, paddingHorizontal: 20, borderRadius: 999, alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 8, backgroundColor: outline ? c.surface : variant === "danger" ? c.error : c.primary, borderWidth: 1, borderColor: outline ? c.line : "transparent", opacity: disabled || loading ? 0.5 : pressed ? 0.7 : 1 })}>{loading ? <ActivityIndicator color={outline ? c.ink : c.onPrimary} /> : null}<Text style={{ color: outline ? c.ink : c.onPrimary, fontWeight: "700", fontSize: 15 }}>{title ?? label ?? children}</Text></Pressable>;
}
export function Field({ label, error, ...props }: TextInputProps & { label: string; error?: string }) {
  const c = useColors(); return <View style={{ gap: 6 }}><Text style={{ color: c.ink, fontSize: 14, fontWeight: "600" }}>{label}</Text><TextInput accessibilityLabel={label} placeholderTextColor={c.muted} {...props} style={[{ minHeight: 48, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 12, borderWidth: 1, borderColor: error ? c.error : c.line, backgroundColor: c.field, color: c.ink, fontSize: 16, ...(props.multiline ? { minHeight: 100, textAlignVertical: "top" as const } : {}) }, props.style]} />{error ? <ErrorNotice message={error} /> : null}</View>;
}
export function ErrorNotice({ message, children }: { message?: string; children?: ReactNode }) { const c = useColors(); return <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ color: c.error, fontSize: 14, lineHeight: 21 }}>{message ?? children}</Text>; }
export function Loading({ label = "Loading…" }: { label?: string }) {
  const c = useColors();
  // Static neutral shapes reserve layout without inventing account values or ignoring reduced motion.
  return <View accessibilityLiveRegion="polite" accessibilityLabel={label} accessibilityRole="progressbar" accessibilityState={{ busy: true }} style={{ padding: 24, gap: 16, minHeight: 264, width: "100%", maxWidth: 900, alignSelf: "center" }}>
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ gap: 14 }}>
      <View style={{ width: "56%", height: 24, borderRadius: 8, backgroundColor: c.line }} />
      <View style={{ width: "88%", height: 14, borderRadius: 7, backgroundColor: c.line }} />
      <View style={{ height: 68, borderRadius: 24, borderWidth: 1, borderColor: c.line, backgroundColor: c.surface, padding: 18 }}><View style={{ width: "66%", height: 14, borderRadius: 7, backgroundColor: c.line }} /></View>
      <View style={{ height: 68, borderRadius: 24, borderWidth: 1, borderColor: c.line, backgroundColor: c.surface, padding: 18 }}><View style={{ width: "46%", height: 14, borderRadius: 7, backgroundColor: c.line }} /></View>
    </View><Body muted>{label}</Body>
  </View>;
}
export function EmptyState({ title, body, children }: { title: string; body?: string; children?: ReactNode }) { return <Card><Title>{title}</Title>{body ? <Body muted>{body}</Body> : null}{children}</Card>; }
export function Chip({ label, selected = false, onPress }: { label: string; selected?: boolean; onPress?: () => void }) { const c = useColors(); return <Pressable accessibilityRole="button" accessibilityState={{ selected }} disabled={!onPress} onPress={onPress} style={{ minHeight: 44, paddingHorizontal: 16, paddingVertical: 11, borderRadius: 999, backgroundColor: selected ? c.primary : c.surface, borderWidth: 1, borderColor: c.line }}><Text style={{ color: selected ? c.onPrimary : c.ink, fontWeight: "600" }}>{label}</Text></Pressable>; }
export function Money({ amount }: { amount: number }) { return <Body>{new Intl.NumberFormat("en-SE", { style: "currency", currency: "SEK", maximumFractionDigits: 0 }).format(amount)}</Body>; }
const styles = StyleSheet.create({ content: { padding: 20, paddingBottom: 32, gap: 20, width: "100%", maxWidth: 900, alignSelf: "center" } });
