import { listingSchema, type Listing } from "@demo/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { ListingBooking } from "./ListingBooking";
import { InlineSpinner, LinkButton, ListingGallery, Pill, SkeletonBlock, StatePanel, softShadow } from "./components";
import { categoryName, describeRemovalError, errorCode, errorStatus, isAbort, removalSuccessText, type RemovalProblem } from "./lib/catalogueSearch";
import { dailyPriceAccessibilityLabel, formatDailyPrice } from "./lib/format";
import { marketRequest } from "./lib/market";
import { useApp } from "./state/AppContext";
import { useColors } from "./theme";
import { useCategories } from "./useCatalogue";

type Load = { status: "loading" } | { status: "ready"; listing: Listing } | { status: "error"; message: string; notFound: boolean };

export function detailErrorMessage(error: unknown): { message: string; notFound: boolean } {
  const status = errorStatus(error);
  if (status === 404 || status === 400) return { message: "This listing is not in the demo catalogue. It may have been removed.", notFound: true };
  if (status === 0) return { message: "We couldn’t reach the demo catalogue. Check your connection and try again.", notFound: false };
  return { message: "This listing couldn’t load right now. The service may be waking up. Try again in a moment.", notFound: false };
}

/** Listing details: same-item gallery, content, owner, price and the shared booking flow. */
export function ListingDetailScreen({ id }: { id: string }) {
  const app = useApp();
  const colors = useColors();
  const { categories } = useCategories();
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [refreshing, setRefreshing] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [removed, setRemoved] = useState<string | null>(null);

  useEffect(() => {
    const request = new AbortController();
    setLoad((current) => current.status === "ready" && current.listing.id === id ? current : { status: "loading" });
    marketRequest(`/listings/${encodeURIComponent(id)}`, { signal: request.signal })
      .then((payload) => {
        if (request.signal.aborted) return;
        const parsed = listingSchema.safeParse(payload);
        setLoad(parsed.success ? { status: "ready", listing: parsed.data } : { status: "error", message: "This listing couldn’t be read. Try again in a moment.", notFound: false });
      })
      .catch((caught: unknown) => { if (!request.signal.aborted && !isAbort(caught)) setLoad({ status: "error", ...detailErrorMessage(caught) }); })
      .finally(() => { if (!request.signal.aborted) setRefreshing(false); });
    return () => request.abort();
  }, [id, attempt, app.revision]);

  const refresh = useCallback(() => { setRefreshing(true); setAttempt((value) => value + 1); }, []);
  const back = () => app.goBack();

  if (removed) {
    return (
      <ScrollView style={{ backgroundColor: colors.paper }} contentContainerStyle={styles.content}>
        <StatePanel kicker="Removed" title="Listing removed" body={removed}>
          <View style={styles.wrap}>
            <Pill label="Back to the catalogue" selected onPress={() => app.navigate({ name: "catalogue" })} />
            <Pill label="Your listings" onPress={() => app.navigate({ name: "my-listings" })} />
          </View>
        </StatePanel>
      </ScrollView>
    );
  }

  return (
    <ScrollView
      style={{ backgroundColor: colors.paper }}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.ink} colors={[colors.ink]} />}
    >
      <View style={{ alignSelf: "flex-start" }}><LinkButton label="← Back" onPress={back} accessibilityLabel="Back" /></View>
      {load.status === "loading" ? <DetailSkeleton /> : null}
      {load.status === "error" ? (
        <StatePanel alert kicker={load.notFound ? "Not found" : "Connection"} title={load.notFound ? "Listing not found" : "We couldn’t load this listing."} body={load.message}>
          <View style={styles.wrap}>
            {load.notFound ? null : <Pill label="Try again" selected onPress={() => setAttempt((value) => value + 1)} />}
            <Pill label="Back to the catalogue" onPress={() => app.navigate({ name: "catalogue" })} />
          </View>
        </StatePanel>
      ) : null}
      {load.status === "ready" ? (
        <ListingContent
          listing={load.listing}
          category={categoryName(load.listing.category, categories)}
          own={Boolean(app.user && load.listing.owner?.id === app.user.id)}
          onRemoved={(text) => { app.invalidate(); setRemoved(text); }}
        />
      ) : null}
    </ScrollView>
  );
}

function ListingContent({ listing, category, own, onRemoved }: { listing: Listing; category: string; own: boolean; onRemoved: (text: string) => void }) {
  const app = useApp();
  const colors = useColors();
  const card = [{ backgroundColor: colors.surface, borderRadius: 24, padding: 20, gap: 12, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line }, softShadow(colors.paper !== "#f2f2f2")];
  const facts: [string, string, string?][] = [["Category", category], ["City", listing.city], ["Price", formatDailyPrice(listing.dailyPriceSek), dailyPriceAccessibilityLabel(listing.dailyPriceSek)]];
  return (
    <View style={{ gap: 18 }}>
      <ListingGallery listing={listing} />
      <View style={{ gap: 6 }}>
        <Text style={{ color: colors.muted, fontSize: 13, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.8 }}>{category}</Text>
        <Text accessibilityRole="header" style={{ color: colors.ink, fontSize: 30, fontWeight: "800", letterSpacing: -0.8 }}>{listing.title}</Text>
        <Text accessibilityLabel={dailyPriceAccessibilityLabel(listing.dailyPriceSek)} style={{ color: colors.ink, fontSize: 20, fontWeight: "800" }}>{formatDailyPrice(listing.dailyPriceSek)}</Text>
        <Text style={{ color: colors.muted, fontSize: 15 }}>{listing.city}</Text>
      </View>
      {own ? <OwnerActions listing={listing} onRemoved={onRemoved} /> : null}
      <View style={card}>
        <Text accessibilityRole="header" style={{ color: colors.ink, fontSize: 18, fontWeight: "800" }}>About this item</Text>
        <Text style={{ color: colors.ink, fontSize: 16, lineHeight: 24 }}>{listing.description}</Text>
        <Text style={{ color: colors.muted, fontSize: 13 }}>Fictional demo item. No real money moves.</Text>
      </View>
      {listing.owner ? (
        <View style={[...card, { flexDirection: "row", alignItems: "center" }]} accessible accessibilityLabel={`Listed by ${listing.owner.name}${own ? ", your listing" : ""}`}>
          <View style={{ width: 48, height: 48, borderRadius: 24, backgroundColor: colors.primary, alignItems: "center", justifyContent: "center" }}>
            <Text style={{ color: colors.onPrimary, fontSize: 20, fontWeight: "800" }}>{listing.owner.name.trim().charAt(0).toUpperCase()}</Text>
          </View>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={{ color: colors.muted, fontSize: 13 }}>Listed by</Text>
            <Text style={{ color: colors.ink, fontSize: 17, fontWeight: "700" }}>{listing.owner.name}</Text>
            {own ? <Text style={{ color: colors.muted, fontSize: 13 }}>Your listing · manage rental requests in your account.</Text> : null}
          </View>
        </View>
      ) : null}
      <View style={card}>
        {facts.map(([label, value, a11y]) => (
          <View key={label} style={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }} accessible accessibilityLabel={`${label}: ${a11y ?? value}`}>
            <Text style={{ color: colors.muted, fontSize: 15 }}>{label}</Text>
            <Text style={{ color: colors.ink, fontSize: 15, fontWeight: "700", flexShrink: 1, textAlign: "right" }}>{value}</Text>
          </View>
        ))}
      </View>
      {own ? (
        <StatePanel title="This is your listing" body="Renters see the booking panel here. You can’t book your own item.">
          <Pill label="Manage rental requests" onPress={() => app.navigate({ name: "requests", tab: "incoming" })} />
        </StatePanel>
      ) : (
        <ListingBooking listing={listing} />
      )}
    </View>
  );
}

/** Owner-only edit and removal. Removal needs an explicit second confirmation and uses DELETE /v1/listings/:id. */
function OwnerActions({ listing, onRemoved }: { listing: Listing; onRemoved: (text: string) => void }) {
  const app = useApp();
  const colors = useColors();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<RemovalProblem | null>(null);
  const inflight = useRef(false);
  const remove = async () => {
    if (inflight.current || !app.user) return;
    inflight.current = true; setBusy(true); setProblem(null);
    try {
      await marketRequest(`/listings/${encodeURIComponent(listing.id)}`, { method: "DELETE", expectedUserId: app.user.id });
      onRemoved(removalSuccessText(listing.title));
    } catch (caught) {
      // lib/market replaces server text with generic copy, so removal wording is chosen by status and code.
      setProblem(describeRemovalError(errorStatus(caught), errorCode(caught), ""));
    } finally {
      inflight.current = false; setBusy(false);
    }
  };
  return (
    <View style={{ gap: 10 }}>
      <View style={styles.wrap}>
        <Pill label="Edit listing" selected onPress={() => app.navigate({ name: "create", id: listing.id })} />
        <Pill label="Remove listing" onPress={() => { setConfirming(true); setProblem(null); }} accessibilityLabel={`Remove ${listing.title}`} />
      </View>
      {confirming ? (
        <StatePanel alert kicker="Confirm" title="Remove this listing?" body={`${listing.title} will be taken out of the catalogue. Any pending requests for it are declined, and renters get their money back. Finished rentals stay in your history.`}>
          {busy ? <InlineSpinner label="Removing…" /> : (
            <View style={styles.wrap}>
              <Pill label="Remove listing" selected onPress={() => { void remove(); }} accessibilityLabel={`Yes, remove ${listing.title}`} />
              <Pill label="Keep listing" onPress={() => setConfirming(false)} />
            </View>
          )}
          {problem ? (
            <View style={{ gap: 6 }}>
              <Text accessibilityRole="alert" style={{ color: colors.error, fontSize: 14 }}>{problem.text}</Text>
              {problem.signIn ? <LinkButton label="Sign in" onPress={() => app.navigate({ name: "login" })} /> : null}
            </View>
          ) : null}
        </StatePanel>
      ) : null}
    </View>
  );
}

function DetailSkeleton() {
  return (
    <View style={{ gap: 16 }} accessible accessibilityLabel="Loading listing" accessibilityState={{ busy: true }}>
      <SkeletonBlock style={{ width: "100%", aspectRatio: 4 / 3, borderRadius: 24 }} />
      <SkeletonBlock style={{ height: 12, width: "30%" }} />
      <SkeletonBlock style={{ height: 30, width: "80%" }} />
      <SkeletonBlock style={{ height: 20, width: "35%" }} />
      <SkeletonBlock style={{ height: 120, width: "100%", borderRadius: 24 }} />
    </View>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, paddingBottom: 48, gap: 16, width: "100%", maxWidth: 820, alignSelf: "center" },
  wrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
});
