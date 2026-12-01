import type { Listing } from "@demo/contracts";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  AccessibilityInfo, ActivityIndicator, Animated, Image, Pressable, ScrollView, StyleSheet, Text, View,
  type LayoutChangeEvent, type NativeScrollEvent, type ScrollViewInstance, type NativeSyntheticEvent, type StyleProp, type ViewStyle,
} from "react-native";
import { dailyPriceAccessibilityLabel, formatDailyPrice } from "./lib/format";
import { galleryIndex, nativeListingImages, photoStatus, settlePhoto, type NativeListingImage, type PhotoSettled } from "./lib/images";
import { useColors } from "./theme";

export type Colors = ReturnType<typeof useColors>;

/** The web card shadow: soft and low, so monochrome cards lift off the #f2f2f2 paper. */
export function softShadow(dark: boolean): ViewStyle {
  return { shadowColor: "#000000", shadowOpacity: dark ? 0.35 : 0.07, shadowRadius: 16, shadowOffset: { width: 0, height: 6 }, elevation: 2 };
}
function isDark(colors: Colors): boolean { return colors.paper !== "#f2f2f2"; }

/** A pulsing neutral block with a fixed size, so layouts do not jump when content lands. */
export function SkeletonBlock({ style }: { style?: StyleProp<ViewStyle> }) {
  const colors = useColors();
  const pulse = useRef(new Animated.Value(0.55)).current;
  const reduceMotion = useReduceMotion();
  useEffect(() => {
    // Reduced motion: a still placeholder, no pulsing.
    if (reduceMotion) { pulse.setValue(0.8); return; }
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 1, duration: 700, useNativeDriver: true }),
      Animated.timing(pulse, { toValue: 0.55, duration: 700, useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [pulse, reduceMotion]);
  return <Animated.View style={[{ backgroundColor: colors.line, borderRadius: 12, opacity: pulse }, style]} />;
}

/** Follows the OS reduce-motion setting. */
export function useReduceMotion(): boolean {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    let live = true;
    AccessibilityInfo.isReduceMotionEnabled().then((value) => { if (live) setReduce(value); }, () => undefined);
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduce);
    return () => { live = false; subscription.remove(); };
  }, []);
  return reduce;
}

/**
 * One listing photo with a stable frame: skeleton while loading, a neutral labelled panel when there is no
 * photo or it fails. It never substitutes another image.
 */
export function ListingPhoto({ image, label, style, contain = false }: { image: NativeListingImage | null; label: string; style?: StyleProp<ViewStyle>; contain?: boolean }) {
  const colors = useColors();
  const uri = image?.uri ?? null;
  // Status is recorded per URI and derived during render. There is no reset effect: a native onLoad for a
  // cached image can arrive before passive effects run, and a reset would then pin the skeleton forever.
  const [settled, setSettled] = useState<PhotoSettled>(null);
  const state = photoStatus(settled, uri);
  // The URI on screen now, read by load callbacks so a late result for a replaced URI is dropped.
  const uriRef = useRef(uri);
  uriRef.current = uri;
  return (
    <View style={[{ backgroundColor: colors.field, overflow: "hidden" }, style]}>
      {image && state !== "error" ? (
        <Image
          source={{ uri: image.uri }}
          accessibilityLabel={image.alt}
          accessibilityIgnoresInvertColors
          resizeMode={contain || image.contain ? "contain" : "cover"}
          onLoad={() => setSettled((current) => settlePhoto(current, image.uri, "ready", uriRef.current))}
          onError={() => setSettled((current) => settlePhoto(current, image.uri, "error", uriRef.current))}
          style={StyleSheet.absoluteFill}
        />
      ) : null}
      {state === "loading" ? <SkeletonBlock style={[StyleSheet.absoluteFill, { borderRadius: 0 }]} /> : null}
      {state === "error" ? (
        <View style={[StyleSheet.absoluteFill, styles.center]} accessible accessibilityLabel={image ? `Photo of ${label} could not load` : `No photo of ${label}`}>
          <Text style={{ color: colors.muted, fontSize: 13, fontWeight: "600" }}>{image ? "Photo unavailable" : "No photo yet"}</Text>
        </View>
      ) : null}
    </View>
  );
}

/** Catalogue card: only the real photo, category, title, city and SEK per day. */
export function ListingCard({ listing, category, onPress, style }: { listing: Listing; category: string; onPress: () => void; style?: StyleProp<ViewStyle> }) {
  const colors = useColors();
  const cover = nativeListingImages(listing).images[0] ?? null;
  const label = [listing.title, `Category: ${category}`, `Location: ${listing.city}`, `Price: ${dailyPriceAccessibilityLabel(listing.dailyPriceSek)}`].join(". ");
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint="Opens the listing"
      style={({ pressed }) => [{ backgroundColor: colors.surface, borderRadius: 24, overflow: "hidden", borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line, opacity: pressed ? 0.85 : 1 }, softShadow(isDark(colors)), style]}
    >
      <ListingPhoto image={cover} label={listing.title} style={{ aspectRatio: 4 / 3, width: "100%" }} />
      <View style={{ padding: 14, gap: 4 }} importantForAccessibility="no-hide-descendants">
        <Text style={{ color: colors.muted, fontSize: 12, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.6 }} numberOfLines={1}>{category}</Text>
        <Text style={{ color: colors.ink, fontSize: 16, fontWeight: "700", lineHeight: 21 }} numberOfLines={2}>{listing.title}</Text>
        <Text style={{ color: colors.muted, fontSize: 14 }} numberOfLines={1}>{listing.city}</Text>
        <Text style={{ color: colors.ink, fontSize: 15, fontWeight: "800", marginTop: 2 }}>{formatDailyPrice(listing.dailyPriceSek)}</Text>
      </View>
    </Pressable>
  );
}

export function ListingCardSkeleton({ style }: { style?: StyleProp<ViewStyle> }) {
  const colors = useColors();
  return (
    <View style={[{ backgroundColor: colors.surface, borderRadius: 24, overflow: "hidden", borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line }, style]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <SkeletonBlock style={{ aspectRatio: 4 / 3, width: "100%", borderRadius: 0 }} />
      <View style={{ padding: 14, gap: 8 }}>
        <SkeletonBlock style={{ height: 10, width: "40%" }} />
        <SkeletonBlock style={{ height: 16, width: "85%" }} />
        <SkeletonBlock style={{ height: 12, width: "50%" }} />
        <SkeletonBlock style={{ height: 14, width: "35%" }} />
      </View>
    </View>
  );
}

/** A panel for empty, error and status states; actions are real buttons. */
export function StatePanel({ kicker, title, body, children, alert = false, busy = false }: { kicker?: string; title: string; body?: string; children?: ReactNode; alert?: boolean; busy?: boolean }) {
  const colors = useColors();
  return (
    <View
      accessibilityRole={alert ? "alert" : "summary"}
      accessibilityLiveRegion="polite"
      accessibilityState={{ busy }}
      style={[{ backgroundColor: colors.surface, borderRadius: 24, padding: 20, gap: 10, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line }, softShadow(isDark(colors))]}
    >
      {kicker ? <Text style={{ color: alert ? colors.error : colors.muted, fontSize: 12, fontWeight: "800", textTransform: "uppercase", letterSpacing: 0.8 }}>{kicker}</Text> : null}
      <Text accessibilityRole="header" style={{ color: colors.ink, fontSize: 19, fontWeight: "800" }}>{title}</Text>
      {body ? <Text style={{ color: colors.muted, fontSize: 15, lineHeight: 22 }}>{body}</Text> : null}
      {children}
    </View>
  );
}

/** Small pill button used for filters and sort; selected is black on white like the web chips. */
export function Pill({ label, selected = false, onPress, accessibilityLabel }: { label: string; selected?: boolean; onPress: () => void; accessibilityLabel?: string }) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ selected }}
      hitSlop={4}
      style={({ pressed }) => ({ minHeight: 40, paddingHorizontal: 15, borderRadius: 999, justifyContent: "center", borderWidth: 1, borderColor: selected ? colors.primary : colors.line, backgroundColor: selected ? colors.primary : colors.surface, opacity: pressed ? 0.75 : 1 })}
    >
      <Text style={{ color: selected ? colors.onPrimary : colors.ink, fontSize: 14, fontWeight: "600" }}>{label}</Text>
    </Pressable>
  );
}

/** Text link styled button. */
export function LinkButton({ label, onPress, accessibilityLabel }: { label: string; onPress: () => void; accessibilityLabel?: string }) {
  const colors = useColors();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} hitSlop={8} style={({ pressed }) => ({ paddingVertical: 8, opacity: pressed ? 0.6 : 1 })}>
      <Text style={{ color: colors.ink, fontSize: 15, fontWeight: "700", textDecorationLine: "underline" }}>{label}</Text>
    </Pressable>
  );
}

export function InlineSpinner({ label }: { label: string }) {
  const colors = useColors();
  return (
    <View accessibilityLiveRegion="polite" accessible accessibilityLabel={label} style={[styles.center, { flexDirection: "row", gap: 10, paddingVertical: 16 }]}>
      <ActivityIndicator color={colors.ink} />
      <Text style={{ color: colors.muted, fontSize: 14 }}>{label}</Text>
    </View>
  );
}

/**
 * Photos of the same listing: swipe, arrows and dots, a stable 4:3 frame, per-photo loading and error.
 * Arrows and dots are only shown when there is more than one photo. Seed photos are labelled illustrative.
 */
export function ListingGallery({ listing }: { listing: Pick<Listing, "id" | "title" | "category" | "hasPhoto" | "photoCount"> }) {
  const colors = useColors();
  const { images, illustrative } = nativeListingImages(listing);
  const [width, setWidth] = useState(0);
  const [index, setIndex] = useState(0);
  const scroller = useRef<ScrollViewInstance>(null);
  const count = images.length;
  useEffect(() => { setIndex(0); scroller.current?.scrollTo({ x: 0, animated: false }); }, [listing.id]);
  const go = useCallback((next: number) => {
    const target = Math.max(0, Math.min(count - 1, next));
    setIndex(target);
    scroller.current?.scrollTo({ x: target * width, animated: true });
  }, [count, width]);
  const onLayout = (event: LayoutChangeEvent) => {
    const next = Math.round(event.nativeEvent.layout.width);
    if (next && next !== width) { setWidth(next); setTimeout(() => scroller.current?.scrollTo({ x: index * next, animated: false }), 0); }
  };
  const onScrollEnd = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (!width) return;
    setIndex(Math.max(0, Math.min(count - 1, Math.round(event.nativeEvent.contentOffset.x / width))));
  };
  const frame: ViewStyle = { width: "100%", aspectRatio: 4 / 3, borderRadius: 24, overflow: "hidden", backgroundColor: colors.field };
  if (count === 0) return <ListingPhoto image={null} label={listing.title} style={frame} />;
  return (
    <View style={{ gap: 10 }}>
      <View
        style={frame}
        onLayout={onLayout}
        accessible={count > 1}
        accessibilityRole={count > 1 ? "adjustable" : undefined}
        accessibilityLabel={count > 1 ? `Photos of ${listing.title}` : undefined}
        accessibilityValue={count > 1 ? { text: `Photo ${index + 1} of ${count}` } : undefined}
        accessibilityActions={count > 1 ? [{ name: "increment" }, { name: "decrement" }] : undefined}
        onAccessibilityAction={(event) => { if (event.nativeEvent.actionName === "increment") go(galleryIndex(index, 1, count)); if (event.nativeEvent.actionName === "decrement") go(galleryIndex(index, -1, count)); }}
      >
        <ScrollView
          ref={scroller}
          horizontal
          pagingEnabled
          scrollEnabled={count > 1}
          showsHorizontalScrollIndicator={false}
          onMomentumScrollEnd={onScrollEnd}
          onScrollEndDrag={onScrollEnd}
          scrollEventThrottle={16}
        >
          {images.map((image) => (
            <ListingPhoto key={image.uri} image={image} label={listing.title} style={{ width: width || 1, height: "100%" }} />
          ))}
        </ScrollView>
        {count > 1 ? (
          <>
            <GalleryArrow side="left" label="Previous photo" onPress={() => go(galleryIndex(index, -1, count))} />
            <GalleryArrow side="right" label="Next photo" onPress={() => go(galleryIndex(index, 1, count))} />
          </>
        ) : null}
        {illustrative ? (
          <View style={{ position: "absolute", left: 12, bottom: 12, backgroundColor: "rgba(17,17,17,0.72)", borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 }}>
            <Text style={{ color: "#ffffff", fontSize: 12, fontWeight: "700" }}>Illustrative photo</Text>
          </View>
        ) : null}
      </View>
      {count > 1 ? (
        <View style={[styles.center, { flexDirection: "row", gap: 2 }]}>
          {images.map((image, dot) => (
            <Pressable key={image.uri} onPress={() => go(dot)} accessibilityRole="button" accessibilityLabel={`Show photo ${dot + 1} of ${count}`} accessibilityState={{ selected: dot === index }} hitSlop={6} style={{ padding: 6 }}>
              <View style={{ width: dot === index ? 18 : 8, height: 8, borderRadius: 4, backgroundColor: dot === index ? colors.ink : colors.line }} />
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function GalleryArrow({ side, label, onPress }: { side: "left" | "right"; label: string; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={8}
      style={({ pressed }) => [{ position: "absolute", top: "50%", marginTop: -22, [side]: 10, width: 44, height: 44, borderRadius: 22, backgroundColor: "rgba(255,255,255,0.92)", opacity: pressed ? 0.7 : 1 }, styles.center, softShadow(false)]}
    >
      <Text style={{ color: "#111111", fontSize: 22, fontWeight: "700", marginTop: -2 }}>{side === "left" ? "‹" : "›"}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({ center: { alignItems: "center", justifyContent: "center" } });
