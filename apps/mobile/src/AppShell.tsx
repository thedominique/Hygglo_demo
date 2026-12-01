import { Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useApp, type MobileRoute } from "./state/AppContext";
import { useColors } from "./theme";
import { Loading } from "./ui";
import { CatalogueScreen } from "./CatalogueScreen";
import { ListingDetailScreen } from "./ListingDetailScreen";
import { CreateListingScreen } from "./CreateListingScreen";
import { AccountScreen } from "./AccountScreen";
import { LoginScreen } from "./LoginScreen";
import { RequestDetailScreen } from "./RequestDetailScreen";
import { RequestsScreen } from "./RequestsScreen";
import { MyListingsScreen } from "./MyListingsScreen";
import { DemandScreen } from "./DemandScreen";
import { WantedScreen } from "./WantedScreen";
import { AboutScreen } from "./AboutScreen";
import { TestsScreen } from "./TestsScreen";
import { NativeTestSteps } from "./NativeTestSteps";

const tabs = [
  { name: "catalogue", label: "Rent", icon: "⌕" },
  { name: "create", label: "Create", icon: "+" },
  { name: "account", label: "Account", icon: "○" },
  { name: "about", label: "About", icon: "i" },
] as const;
function routeScreen(route: MobileRoute) {
  switch (route.name) {
    case "catalogue": return null;
    case "listing": return <ListingDetailScreen id={route.id} />;
    case "create": return <CreateListingScreen id={route.id} />;
    case "account": return <AccountScreen />;
    case "login": return <LoginScreen />;
    case "request": return <RequestDetailScreen id={route.id} />;
    case "requests": return <RequestsScreen tab={route.tab} />;
    case "my-listings": return <MyListingsScreen />;
    case "demand": return <DemandScreen />;
    case "wanted": return <WantedScreen />;
    case "about": return <AboutScreen />;
    case "tests": return <TestsScreen />;
  }
}
function activeTab(route: MobileRoute): string {
  if (["login", "request", "requests", "my-listings"].includes(route.name)) return "account";
  if (["tests", "demand", "wanted"].includes(route.name)) return "about";
  if (route.name === "listing") return "catalogue";
  return route.name;
}
// Listing detail contains an account-owned checkout; hide it until resume validation completes.
const publicRoutes = new Set(["catalogue", "about", "tests"]);
export function AppShell() {
  const { route, navigate, goBack, user, sessionLoading, toast } = useApp();
  const colors = useColors();
  const catalogueVisible = route.name === "catalogue";
  const validating = sessionLoading && !publicRoutes.has(route.name);
  const showBack = !tabs.some(tab => tab.name === route.name) || (route.name === "create" && !!route.id);
  return <SafeAreaView edges={["top", "right", "bottom", "left"]} style={{ flex: 1, backgroundColor: colors.paper }}>
    <View style={[styles.header, { borderBottomColor: colors.line }]}>
      {showBack ? <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={goBack} style={styles.back}><Text style={{ color: colors.ink, fontSize: 17 }}>‹ Back</Text></Pressable> : <Pressable accessibilityRole="button" accessibilityLabel="Dominique home" onPress={() => navigate({ name: "catalogue" })} style={styles.brand}>
        <View style={{ height: 28, width: 28, borderRadius: 9, backgroundColor: colors.primary, alignItems: "center", justifyContent: "center" }}><Text style={{ color: colors.onPrimary, fontSize: 21, fontWeight: "800" }}>D</Text></View><Text style={{ color: colors.ink, fontWeight: "800", fontSize: 18, letterSpacing: -0.5 }}>Dominique</Text>
      </Pressable>}
      <View style={styles.headerActions}><View style={{ borderRadius: 999, borderWidth: 1, borderColor: colors.line, paddingHorizontal: 10, paddingVertical: 5 }}><Text style={{ color: colors.muted, fontWeight: "600", fontSize: 11 }}>FICTIONAL DEMO</Text></View><NativeTestSteps /></View>
    </View>
    <View style={{ flex: 1 }}>
      {/* Preserve the catalogue's search, paging and scroll position on ordinary Back. */}
      <View style={catalogueVisible ? styles.page : styles.hidden} pointerEvents={catalogueVisible ? "auto" : "none"} accessibilityElementsHidden={!catalogueVisible} importantForAccessibility={catalogueVisible ? "auto" : "no-hide-descendants"}><CatalogueScreen /></View>
      {!catalogueVisible ? <View key={`${user?.id ?? "guest"}:${route.name}:${"id" in route ? route.id ?? "" : ""}`} style={validating ? styles.hidden : styles.page} pointerEvents={validating ? "none" : "auto"} accessibilityElementsHidden={validating} importantForAccessibility={validating ? "no-hide-descendants" : "auto"}>{routeScreen(route)}</View> : null}
      {validating ? <View style={styles.page}><Loading label="Checking demo account…" /></View> : null}
      {toast ? <View pointerEvents="none" style={{ position: "absolute", top: 12, left: 20, right: 20, alignItems: "center" }}><View accessibilityLiveRegion="polite" style={{ backgroundColor: colors.primary, borderRadius: 999, paddingHorizontal: 20, paddingVertical: 12, maxWidth: 500 }}><Text style={{ color: colors.onPrimary, fontWeight: "700", textAlign: "center" }}>{toast}</Text></View></View> : null}
    </View>
    <View accessibilityRole="tablist" style={[styles.nav, { borderTopColor: colors.line, backgroundColor: colors.surface }]}>
      {tabs.map(tab => {
        const selected = activeTab(route) === tab.name;
        return <Pressable key={tab.name} accessibilityRole="tab" accessibilityLabel={tab.label} accessibilityState={{ selected }} onPress={() => navigate({ name: tab.name })} style={({ pressed }) => [styles.tab, { backgroundColor: selected ? colors.primary : "transparent", opacity: pressed ? 0.65 : 1 }]}><Text style={{ color: selected ? colors.onPrimary : colors.muted, fontSize: 21, lineHeight: 23, fontWeight: "600" }}>{tab.icon}</Text><Text style={{ color: selected ? colors.onPrimary : colors.muted, fontSize: 12, fontWeight: "700" }}>{tab.label}</Text></Pressable>;
      })}
    </View>
  </SafeAreaView>;
}
const styles = StyleSheet.create({
  header: { minHeight: 64, paddingHorizontal: 16, paddingVertical: 8, flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  headerActions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "flex-end", gap: 6, maxWidth: "100%", marginLeft: "auto" },
  brand: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44, maxWidth: "100%" },
  back: { minHeight: 44, minWidth: 80, justifyContent: "center" },
  page: { flex: 1 }, hidden: { display: "none" },
  nav: { flexDirection: "row", gap: 6, paddingHorizontal: 12, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth },
  tab: { flex: 1, minHeight: 56, borderRadius: 22, alignItems: "center", justifyContent: "center", gap: 2 },
});
