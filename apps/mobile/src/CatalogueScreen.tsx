import type { Listing, SearchAssistResponse } from "@demo/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FlatList, Keyboard, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions,
  type NativeScrollEvent, type NativeSyntheticEvent, type ListViewToken,
} from "react-native";
import { InlineSpinner, LinkButton, ListingCard, ListingCardSkeleton, Pill, StatePanel, softShadow } from "./components";
import {
  ASSIST_GREETING, ASSIST_HELP, MAX_ASSIST_MESSAGE, MAX_QUERY, MISSING_HELP, NEAR_CITIES, OCCASIONS, SORT_OPTIONS, activeFilterCount, alternativeReason, applyAssist,
  assistChips, assistContext, assistErrorMessage, categoryName, dateRangeError, expandLabel, hasAnyAssistFilter, hasSearchFilters, catalogueSummary,
  sanitizeAssistFilters, wantedRoute, type CatalogueFilters, type CatalogueSort,
} from "./lib/catalogueSearch";
import { marketRequest } from "./lib/market";
import { useApp } from "./state/AppContext";
import { useColors } from "./theme";
import { useCatalogue, useCategories, useRecommendationImpressions, type CatalogueState } from "./useCatalogue";
import { searchAssistResponseSchema } from "@demo/contracts";

const VIEWABILITY = { itemVisiblePercentThreshold: 50, minimumViewTime: 250 };

/** The native catalogue: server search, filters, paging, alternatives, explicit assistant and wanted CTA. */
export function CatalogueScreen() {
  const app = useApp();
  const colors = useColors();
  const window = useWindowDimensions();
  const [measured, setMeasured] = useState(0);
  // The list's own width, not the window's: split view, web and tablets all size cards correctly.
  const width = measured || window.width;
  const columns = width >= 1000 ? 4 : width >= 700 ? 3 : 2;
  const userId = app.sessionLoading ? null : app.user?.id ?? null;
  const catalogue = useCatalogue({ userId, sessionLoading: app.sessionLoading, revision: app.revision });
  const { categories, failed: categoriesFailed } = useCategories();
  const name = useCallback((slug: string) => categoryName(slug, categories), [categories]);
  const active = app.route.name === "catalogue";
  const seen = useRecommendationImpressions(userId, catalogue.filters.sort, catalogue.page?.ranking.source, active);
  const seenRef = useRef(seen);
  seenRef.current = seen;
  const onViewable = useRef(({ viewableItems }: { viewableItems: ListViewToken[] }) => {
    seenRef.current(viewableItems.filter((token) => token.isViewable).map((token) => (token.item as Listing).id));
  }).current;

  const list = useRef<FlatList<Listing>>(null);
  const restored = useRef<string | null>(null);
  useEffect(() => {
    // Restore the saved scroll once per identity after its cards are back (e.g. after a remount on Back).
    if (!catalogue.page || restored.current === catalogue.identity) return;
    restored.current = catalogue.identity;
    const y = catalogue.scrollY;
    if (y > 0) setTimeout(() => list.current?.scrollToOffset({ offset: y, animated: false }), 0);
  }, [catalogue.page, catalogue.identity, catalogue.scrollY]);
  const lastFilters = useRef(catalogue.filters);
  useEffect(() => {
    if (lastFilters.current !== catalogue.filters) { lastFilters.current = catalogue.filters; list.current?.scrollToOffset({ offset: 0, animated: false }); }
  }, [catalogue.filters]);
  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => catalogue.saveScroll(event.nativeEvent.contentOffset.y);

  const open = (listing: Listing) => app.navigate({ name: "listing", id: listing.id });
  const showSkeleton = app.sessionLoading || (!catalogue.page && catalogue.status !== "error" && !catalogue.invalid);
  const data = showSkeleton || catalogue.invalid ? [] : catalogue.items;
  const gap = 12;
  const cardWidth = Math.floor((width - 32 - gap * (columns - 1)) / columns);

  return (
    <View style={{ flex: 1, backgroundColor: colors.paper }} onLayout={(event) => { const next = Math.round(event.nativeEvent.layout.width); if (next && next !== measured) setMeasured(next); }}>
      <FlatList
        ref={list}
        key={`grid-${columns}`}
        data={data}
        keyExtractor={(item) => item.id}
        numColumns={columns}
        columnWrapperStyle={{ gap, paddingHorizontal: 16 }}
        contentContainerStyle={{ paddingBottom: 48, gap: 14 }}
        renderItem={({ item }) => <ListingCard listing={item} category={name(item.category)} onPress={() => open(item)} style={{ width: cardWidth }} />}
        onEndReached={() => { if (catalogue.hasMore && catalogue.moreStatus === "idle") catalogue.loadMore(); }}
        onEndReachedThreshold={0.6}
        onScroll={onScroll}
        scrollEventThrottle={64}
        onViewableItemsChanged={onViewable}
        viewabilityConfig={VIEWABILITY}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        refreshControl={<RefreshControl refreshing={catalogue.refreshing} onRefresh={catalogue.refresh} tintColor={colors.ink} colors={[colors.ink]} />}
        ListHeaderComponent={
          <CatalogueHeader catalogue={catalogue} categories={categories} categoriesFailed={categoriesFailed} name={name} showSkeleton={showSkeleton} columns={columns} cardWidth={cardWidth} />
        }
        ListFooterComponent={showSkeleton || catalogue.invalid || (!catalogue.page && catalogue.status === "error") ? undefined : <CatalogueFooter catalogue={catalogue} name={name} onOpen={open} />}
      />
    </View>
  );
}

function CatalogueHeader({ catalogue, categories, categoriesFailed, name, showSkeleton, columns, cardWidth }: {
  catalogue: CatalogueState; categories: { slug: string; name: string }[]; categoriesFailed: boolean; name: (slug: string) => string; showSkeleton: boolean; columns: number; cardWidth: number;
}) {
  const app = useApp();
  const colors = useColors();
  const { filters, page } = catalogue;
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [assistOpen, setAssistOpen] = useState(false);
  const searching = hasSearchFilters(filters);
  const count = activeFilterCount(filters);
  const submit = () => { Keyboard.dismiss(); catalogue.search("traditional", { ...filters, q: catalogue.draft.slice(0, MAX_QUERY) }); };

  return (
    <View style={{ gap: 14, paddingTop: 12 }}>
      <View style={{ paddingHorizontal: 16, gap: 4 }}>
        <Text accessibilityRole="header" style={{ color: colors.ink, fontSize: 32, fontWeight: "800", letterSpacing: -1 }}>Catalogue</Text>
        <Text style={{ color: colors.muted, fontSize: 15 }}>Find something to borrow, in a city near you.</Text>
      </View>

      <View style={[{ marginHorizontal: 16, flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: colors.surface, borderRadius: 999, paddingLeft: 18, paddingRight: 6, minHeight: 56, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line }, softShadow(colors.paper !== "#f2f2f2")]}>
        <TextInput
          value={catalogue.draft}
          onChangeText={catalogue.setDraft}
          onSubmitEditing={submit}
          placeholder="What do you want to rent?"
          placeholderTextColor={colors.muted}
          accessibilityLabel="Search the demo catalogue"
          accessibilityHint="Press search to run it"
          returnKeyType="search"
          maxLength={MAX_QUERY}
          autoCorrect={false}
          style={{ flex: 1, color: colors.ink, fontSize: 16, minHeight: 48 }}
        />
        {catalogue.draft ? (
          <Pressable onPress={() => catalogue.setDraft("")} accessibilityRole="button" accessibilityLabel="Clear search text" hitSlop={8} style={{ padding: 8 }}>
            <Text style={{ color: colors.muted, fontSize: 18 }}>×</Text>
          </Pressable>
        ) : null}
        <Pressable onPress={submit} accessibilityRole="button" accessibilityLabel="Search" style={({ pressed }) => ({ backgroundColor: colors.primary, borderRadius: 999, minHeight: 44, paddingHorizontal: 18, justifyContent: "center", opacity: pressed ? 0.75 : 1 })}>
          <Text style={{ color: colors.onPrimary, fontWeight: "700", fontSize: 15 }}>Search</Text>
        </Pressable>
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingHorizontal: 16 }} keyboardShouldPersistTaps="handled">
        <Pill label={count ? `Filters · ${count}` : "Filters"} selected={filtersOpen} onPress={() => setFiltersOpen((value) => !value)} accessibilityLabel={`Filters${count ? `, ${count} active` : ""}, ${filtersOpen ? "expanded" : "collapsed"}`} />
        <Pill label="Ask the search assistant" selected={assistOpen} onPress={() => setAssistOpen((value) => !value)} />
        <Pill label="All categories" selected={!filters.category && !filters.occasion} onPress={() => catalogue.setFilters({ ...filters, category: "", occasion: "" })} />
        {categories.map((item) => <Pill key={item.slug} label={item.name} selected={filters.category === item.slug} onPress={() => catalogue.setFilters({ ...filters, category: filters.category === item.slug ? "" : item.slug, occasion: "" })} />)}
      </ScrollView>
      {categoriesFailed ? <Text accessibilityRole="text" style={{ color: colors.muted, fontSize: 13, paddingHorizontal: 16 }}>Category filters are temporarily unavailable. You can still search by name or city.</Text> : null}

      {assistOpen ? <AssistPanel catalogue={catalogue} categories={categories} name={name} onClose={() => setAssistOpen(false)} /> : null}
      {filtersOpen ? <FiltersPanel catalogue={catalogue} categories={categories} /> : null}

      {count > 0 || searching ? (
        <View style={{ paddingHorizontal: 16, flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
          {filters.q ? <Text style={{ color: colors.ink, fontSize: 14 }}>Results for “{filters.q}”</Text> : null}
          <LinkButton label="Clear filters" onPress={catalogue.clear} />
        </View>
      ) : null}

      <View style={{ paddingHorizontal: 16, gap: 10 }}>
        {catalogue.invalid ? (
          <StatePanel alert kicker="Check your filters" title="Those filters could not be read." body={`${catalogue.invalid} Choose today or future dates, up to 30 days.`}>
            <LinkButton label="Clear filters →" onPress={catalogue.clear} />
          </StatePanel>
        ) : app.sessionLoading ? (
          <Text accessibilityLiveRegion="polite" style={{ color: colors.muted, fontSize: 14 }}>Checking your session… Your own listings stay out of the catalogue.</Text>
        ) : !page && catalogue.status === "error" ? (
          <StatePanel alert kicker="Connection" title="We couldn’t load the catalogue." body={catalogue.error ?? undefined}>
            <View style={{ flexDirection: "row", gap: 10, flexWrap: "wrap" }}>
              <Pill label="Try again" selected onPress={catalogue.retry} />
              {catalogue.errorStatus === 401 ? <Pill label="Sign in" onPress={() => app.navigate({ name: "login" })} /> : null}
            </View>
          </StatePanel>
        ) : page ? (
          <>
            {(() => {
              const summary = catalogueSummary(page, catalogue.items.length, filters);
              return (
                <>
                  <Text accessibilityRole="summary" accessibilityLiveRegion="polite" style={{ color: colors.ink, fontSize: 15 }}>{summary.count}</Text>
                  {summary.notices.map((notice) => <Text key={notice} style={{ color: colors.muted, fontSize: 13 }}>{notice}</Text>)}
                </>
              );
            })()}
            {catalogue.error ? (
              <View accessibilityRole="alert" style={{ flexDirection: "row", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                <Text style={{ color: colors.error, fontSize: 14, flexShrink: 1 }}>{catalogue.error}</Text>
                <Pill label="Try again" onPress={catalogue.retry} />
              </View>
            ) : null}
            {page.total === 0 ? (
              <StatePanel title="No items found this time." body="Try another search, city or date range.">
                <LinkButton label="See all demo items →" onPress={catalogue.clear} />
              </StatePanel>
            ) : searching ? <Text accessibilityRole="header" style={{ color: colors.ink, fontSize: 20, fontWeight: "800" }}>Search results</Text> : null}
          </>
        ) : null}
      </View>
      {showSkeleton && !catalogue.invalid ? (
        <View accessibilityLabel="Loading items" accessibilityState={{ busy: true }} style={{ flexDirection: "row", flexWrap: "wrap", rowGap: 14, columnGap: 12, paddingHorizontal: 16 }}>
          {Array.from({ length: columns * 2 }, (_, index) => <ListingCardSkeleton key={index} style={{ width: cardWidth }} />)}
        </View>
      ) : null}
    </View>
  );
}

function FiltersPanel({ catalogue, categories }: { catalogue: CatalogueState; categories: { slug: string; name: string }[] }) {
  const colors = useColors();
  const { filters, page } = catalogue;
  const [start, setStart] = useState(filters.startDate);
  const [end, setEnd] = useState(filters.endDate);
  useEffect(() => { setStart(filters.startDate); setEnd(filters.endDate); }, [filters.startDate, filters.endDate]);
  const dateError = start || end ? dateRangeError(start, end, catalogue.today) : null;
  const cities = useMemo(() => [...new Set(page?.cities ?? [])].sort((a, b) => a.localeCompare(b, "sv")), [page?.cities]);
  const set = (patch: Partial<CatalogueFilters>) => catalogue.setFilters({ ...filters, ...patch });
  const heading = (text: string) => <Text accessibilityRole="header" style={{ color: colors.ink, fontSize: 15, fontWeight: "800" }}>{text}</Text>;
  const field = { minHeight: 48, borderRadius: 14, paddingHorizontal: 14, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.field, color: colors.ink, fontSize: 16, flex: 1 } as const;
  return (
    <View style={[{ marginHorizontal: 16, backgroundColor: colors.surface, borderRadius: 24, padding: 18, gap: 14, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line }, softShadow(colors.paper !== "#f2f2f2")]}>
      {heading("Sort by")}
      <View style={styles.wrap}>{SORT_OPTIONS.map((option) => <Pill key={option.value} label={option.label} selected={filters.sort === option.value} onPress={() => set({ sort: option.value as CatalogueSort, nearCity: option.value === "nearest" ? filters.nearCity || NEAR_CITIES[0] : "" })} />)}</View>
      {filters.sort === "nearest" ? (
        <View style={{ gap: 8 }}>
          <Text style={{ color: colors.muted, fontSize: 13 }}>Measure distance from (no location is requested):</Text>
          <View style={styles.wrap}>{NEAR_CITIES.map((city) => <Pill key={city} label={city} selected={filters.nearCity === city} onPress={() => set({ nearCity: city })} accessibilityLabel={`Nearest to ${city}`} />)}</View>
        </View>
      ) : null}
      {heading("City")}
      <View style={styles.wrap}>
        <Pill label="All cities" selected={!filters.city} onPress={() => set({ city: "" })} />
        {(filters.city && !cities.includes(filters.city) ? [filters.city, ...cities] : cities).map((city) => <Pill key={city} label={city} selected={filters.city === city} onPress={() => set({ city })} />)}
      </View>
      {heading("Occasion")}
      <View style={styles.wrap}>{OCCASIONS.map((occasion) => <Pill key={occasion.id} label={occasion.label} selected={filters.occasion === occasion.id} onPress={() => set({ occasion: filters.occasion === occasion.id ? "" : occasion.id, category: "" })} />)}</View>
      {categories.length === 0 ? null : null}
      {heading("Rental dates (optional)")}
      <Text style={{ color: colors.muted, fontSize: 13 }}>Dates as YYYY-MM-DD, end inclusive. Without dates, availability is not checked.</Text>
      <View style={{ flexDirection: "row", gap: 10 }}>
        <TextInput value={start} onChangeText={setStart} placeholder="Start date" placeholderTextColor={colors.muted} accessibilityLabel="Available from, YYYY-MM-DD" autoCapitalize="none" autoCorrect={false} keyboardType="numbers-and-punctuation" maxLength={10} style={field} />
        <TextInput value={end} onChangeText={setEnd} placeholder="End date" placeholderTextColor={colors.muted} accessibilityLabel="Until, inclusive, YYYY-MM-DD" autoCapitalize="none" autoCorrect={false} keyboardType="numbers-and-punctuation" maxLength={10} style={field} />
      </View>
      {dateError && start.length === 10 && end.length === 10 ? <Text accessibilityRole="alert" style={{ color: colors.error, fontSize: 14 }}>{dateError}</Text> : null}
      <View style={styles.wrap}>
        <Pill label="Apply dates" selected onPress={() => { if (!dateRangeError(start, end, catalogue.today) && start && end) set({ startDate: start, endDate: end }); }} accessibilityLabel={dateError ? `Apply dates, unavailable: ${dateError}` : "Apply dates"} />
        <Pill label="Any dates" selected={!filters.startDate} onPress={() => { setStart(""); setEnd(""); set({ startDate: "", endDate: "" }); }} />
      </View>
    </View>
  );
}

type AssistTurn = { message: string; reply: SearchAssistResponse | null; issues: string[]; error: string | null };

/** Explicit assistant: the user asks, reads the proposed search, then applies it. Nothing runs on its own. */
function AssistPanel({ catalogue, categories, name, onClose }: { catalogue: CatalogueState; categories: { slug: string; name: string }[]; name: (slug: string) => string; onClose: () => void }) {
  const colors = useColors();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [turn, setTurn] = useState<AssistTurn | null>(null);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const ask = async () => {
    const text = message.trim();
    if (!text || busy) return;
    Keyboard.dismiss();
    controller.current?.abort();
    const request = new AbortController();
    controller.current = request;
    setBusy(true);
    try {
      const payload = await marketRequest("/search/assist", { method: "POST", body: { message: text.slice(0, MAX_ASSIST_MESSAGE), context: assistContext(catalogue.filters) }, signal: request.signal });
      const reply = searchAssistResponseSchema.parse(payload);
      const cleaned = sanitizeAssistFilters(reply.filters, { categories: categories.map((item) => item.slug), cities: catalogue.page?.cities ?? [], today: catalogue.today });
      setTurn({ message: text, reply: { ...reply, filters: cleaned.filters }, issues: cleaned.issues, error: null });
      setMessage("");
    } catch (caught) {
      if (request.signal.aborted) return;
      setTurn({ message: text, reply: null, issues: [], error: assistErrorMessage(caught) });
    } finally {
      if (controller.current === request) { controller.current = null; setBusy(false); }
    }
  };
  const reply = turn?.reply ?? null;
  const canApply = Boolean(reply && hasAnyAssistFilter(reply.filters) && turn && turn.issues.length === 0);
  return (
    <View accessibilityLabel="Search assistant" style={[{ marginHorizontal: 16, backgroundColor: colors.surface, borderRadius: 24, padding: 18, gap: 12, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line }, softShadow(colors.paper !== "#f2f2f2")]}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
        <Text accessibilityRole="header" style={{ color: colors.ink, fontSize: 17, fontWeight: "800" }}>Search assistant</Text>
        <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Close search assistant" hitSlop={8} style={{ padding: 6 }}><Text style={{ color: colors.muted, fontSize: 20 }}>×</Text></Pressable>
      </View>
      <Text style={{ color: colors.ink, fontSize: 15 }}>{ASSIST_GREETING}</Text>
      <Text style={{ color: colors.muted, fontSize: 13 }}>{ASSIST_HELP}</Text>
      {turn ? (
        <View style={{ gap: 8 }} accessibilityLiveRegion="polite">
          <Text style={{ color: colors.muted, fontSize: 13 }}>You: {turn.message}</Text>
          {turn.error ? <Text accessibilityRole="alert" style={{ color: colors.error, fontSize: 14 }}>{turn.error}</Text> : null}
          {reply ? (
            <>
              <Text style={{ color: colors.ink, fontSize: 15 }}>{reply.message}</Text>
              {reply.notice ? <Text style={{ color: colors.muted, fontSize: 13 }}>{reply.notice}</Text> : null}
              {hasAnyAssistFilter(reply.filters) ? (
                <View style={{ gap: 6 }}>
                  <Text style={{ color: colors.ink, fontSize: 13, fontWeight: "700" }}>Search I will apply</Text>
                  <View style={styles.wrap}>{assistChips(reply.filters, name).map((chip) => <View key={chip.key} style={{ borderRadius: 999, borderWidth: 1, borderColor: colors.line, paddingHorizontal: 12, paddingVertical: 6 }}><Text style={{ color: colors.ink, fontSize: 13 }}>{chip.label}</Text></View>)}</View>
                  {!reply.filters.startDate ? <Text style={{ color: colors.muted, fontSize: 13 }}>No dates set, so availability is not checked.</Text> : null}
                </View>
              ) : null}
              {reply.missing.length ? <Text style={{ color: colors.muted, fontSize: 13 }}>Still open: {reply.missing.map((item) => MISSING_HELP[item]).join(", ")}.</Text> : null}
              {turn.issues.map((issue) => <Text key={issue} accessibilityRole="alert" style={{ color: colors.error, fontSize: 13 }}>{issue}</Text>)}
              {canApply ? (
                <Pill label="Show matching items" selected onPress={() => { catalogue.search("ai-search", applyAssist(catalogue.filters, reply.filters)); onClose(); }} />
              ) : null}
            </>
          ) : null}
        </View>
      ) : null}
      <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
        <TextInput
          value={message}
          onChangeText={setMessage}
          onSubmitEditing={() => { void ask(); }}
          placeholder="E.g. a tent in Umeå next weekend"
          placeholderTextColor={colors.muted}
          accessibilityLabel="Describe what you need"
          returnKeyType="send"
          maxLength={MAX_ASSIST_MESSAGE}
          style={{ flex: 1, minHeight: 48, borderRadius: 14, paddingHorizontal: 14, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.field, color: colors.ink, fontSize: 16 }}
        />
        <Pill label={busy ? "Asking…" : "Ask"} selected onPress={() => { void ask(); }} accessibilityLabel={busy ? "Asking the assistant" : "Ask the assistant"} />
      </View>
    </View>
  );
}

function CatalogueFooter({ catalogue, name, onOpen }: { catalogue: CatalogueState; name: (slug: string) => string; onOpen: (listing: Listing) => void }) {
  const app = useApp();
  const colors = useColors();
  const { page, alternatives, filters } = catalogue;
  if (!page) return null;
  const searching = hasSearchFilters(filters);
  const ended = page.nextOffset === null;
  return (
    <View style={{ paddingHorizontal: 16, gap: 18, paddingTop: 8 }}>
      {catalogue.moreStatus === "loading" ? <InlineSpinner label="Loading more items…" /> : null}
      {catalogue.moreStatus === "error" ? (
        <View accessibilityRole="alert" style={{ gap: 8, alignItems: "flex-start" }}>
          <Text style={{ color: colors.error, fontSize: 14 }}>{catalogue.moreError}</Text>
          <Pill label="Try again" selected onPress={catalogue.loadMore} />
        </View>
      ) : null}
      {catalogue.hasMore && catalogue.moreStatus === "idle" ? <Pill label="Show more items" onPress={catalogue.loadMore} /> : null}
      {ended && alternatives.status !== "idle" ? (
        <View style={{ gap: 10 }}>
          <Text accessibilityRole="header" style={{ color: colors.ink, fontSize: 20, fontWeight: "800" }}>Outside your search</Text>
          <Text style={{ color: colors.muted, fontSize: 14 }}>From a broader search, outside your exact filters.</Text>
          {alternatives.status === "loading" ? <InlineSpinner label="Looking for related options…" /> : null}
          {alternatives.status === "error" ? (
            <View accessibilityRole="alert" style={{ gap: 8, alignItems: "flex-start" }}>
              <Text style={{ color: colors.muted, fontSize: 14 }}>Related options couldn’t load. Your search results above are unaffected.</Text>
              <Pill label="Try again" onPress={alternatives.retry} />
            </View>
          ) : null}
          {alternatives.cards.length ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 12, paddingVertical: 6 }}>
              {alternatives.cards.map((card) => {
                const plan = alternatives.plans.find((entry) => entry.kind === card.kind);
                return (
                  <View key={card.listing.id} style={{ width: 200, gap: 6 }}>
                    <ListingCard listing={card.listing} category={name(card.listing.category)} onPress={() => onOpen(card.listing)} />
                    <Text style={{ color: colors.muted, fontSize: 12 }}>{alternativeReason(card, plan, name)}</Text>
                  </View>
                );
              })}
            </ScrollView>
          ) : alternatives.status === "ready" ? <Text style={{ color: colors.muted, fontSize: 14 }}>No related options outside your search.</Text> : null}
          {alternatives.plans.length ? (
            <View style={{ gap: 8 }}>
              <Text style={{ color: colors.ink, fontSize: 15, fontWeight: "700" }}>Expand your search</Text>
              <View style={styles.wrap}>{alternatives.plans.map((plan) => <Pill key={plan.kind} label={expandLabel(plan, name)} onPress={() => catalogue.setFilters(plan.filters)} />)}</View>
            </View>
          ) : null}
        </View>
      ) : null}
      {ended && searching ? (
        <StatePanel title="Can’t find what you need?" body="Post a wanted request. It shows other members what people need, so someone who has the item can list it. There is no guarantee anyone will. Posting needs a fictional demo account.">
          <View style={styles.wrap}>
            <Pill label="Post a wanted request" selected onPress={() => app.navigate(wantedRoute(catalogue.committed))} />
            <Pill label="Browse what people are looking for" onPress={() => app.navigate({ name: "demand" })} />
          </View>
        </StatePanel>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({ wrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 } });
