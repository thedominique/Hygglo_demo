import { useCallback, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Modal, Pressable, ScrollView, Text, View } from "react-native";
import { useApp } from "./state/AppContext";
import { useColors } from "./theme";
import { getStored, removeStored, setStored } from "./lib/persistence";
import {
  INITIAL_GUIDE_STATE, NATIVE_TEST_STEPS, NATIVE_TEST_STEPS_KEY, backGuideStep, goToGuideStep, minimiseGuide, nextGuideStep,
  parseGuideState, resetGuide, resumeGuide, serializeGuideState, startGuide, stepAction, type GuideState,
} from "./lib/nativeTestSteps";

/** Opt-in "Test steps" guide: a compact header button and a short bottom sheet. Device-local progress only; it never submits, pays, generates, deletes or signs in. */
export function NativeTestSteps() {
  const { route, navigate } = useApp();
  const c = useColors();
  const [state, setState] = useState<GuideState>(INITIAL_GUIDE_STATE);
  const [showAll, setShowAll] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const [reduceMotion, setReduceMotion] = useState(false);
  const loadedRef = useRef(false);
  useEffect(() => {
    let live = true;
    getStored(NATIVE_TEST_STEPS_KEY).then(raw => parseGuideState(raw), () => parseGuideState(null)).then(s => { if (live) { loadedRef.current = true; setState(prev => prev.loaded && prev.status ? prev : s); } });
    AccessibilityInfo.isReduceMotionEnabled().then(v => { if (live) setReduceMotion(v); }, () => {});
    return () => { live = false; };
  }, []);
  const update = useCallback((next: GuideState) => {
    setState(next); setHint(null);
    void (next.status === null && next.step === 0 ? removeStored(NATIVE_TEST_STEPS_KEY) : setStored(NATIVE_TEST_STEPS_KEY, serializeGuideState(next))).catch(() => {});
  }, []);
  const step = NATIVE_TEST_STEPS[state.step];
  const open = state.status === "active";
  const minimised = state.status === "minimised";
  const action = stepAction(step, route);
  const btn = { minHeight: 44, minWidth: 44, paddingHorizontal: 14, borderRadius: 999, alignItems: "center" as const, justifyContent: "center" as const, borderWidth: 1, borderColor: c.line };
  const Btn = ({ label, onPress, primary = false, disabled = false, id }: { label: string; onPress: () => void; primary?: boolean; disabled?: boolean; id: string }) =>
    <Pressable testID={id} nativeID={id} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
      style={({ pressed }) => [btn, { backgroundColor: primary ? c.primary : c.surface, opacity: disabled ? 0.4 : pressed ? 0.65 : 1 }]}>
      <Text style={{ color: primary ? c.onPrimary : c.ink, fontWeight: "700", fontSize: 15 }}>{label}</Text>
    </Pressable>;
  const entryLabel = minimised ? `Resume ${state.step + 1}/${NATIVE_TEST_STEPS.length}` : "Test steps";
  return <>
    <Pressable testID="native-test-steps-button" nativeID="native-test-steps-button" accessibilityRole="button"
      accessibilityLabel={minimised ? `Resume Test steps, step ${state.step + 1} of ${NATIVE_TEST_STEPS.length}` : "Test steps"}
      onPress={() => update(minimised ? resumeGuide(state) : startGuide(state))}
      style={({ pressed }) => [btn, { opacity: pressed ? 0.65 : 1, backgroundColor: minimised ? c.primary : "transparent" }]}>
      <Text style={{ color: minimised ? c.onPrimary : c.ink, fontWeight: "700", fontSize: 13 }}>{entryLabel}</Text>
    </Pressable>
    <Modal visible={open} transparent animationType={reduceMotion ? "none" : "slide"} onRequestClose={() => update(minimiseGuide(state))} supportedOrientations={["portrait", "landscape"]}>
      <View style={{ flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,0.25)" }}>
        <Pressable accessibilityLabel="Minimise Test steps" accessibilityRole="button" style={{ flex: 1 }} onPress={() => update(minimiseGuide(state))} />
        <View testID="native-test-steps-sheet" nativeID="native-test-steps-sheet" accessibilityViewIsModal style={{ maxHeight: "70%", backgroundColor: c.surface, borderTopLeftRadius: 24, borderTopRightRadius: 24, borderWidth: 1, borderColor: c.line, padding: 20, gap: 12 }}>
          <Text accessibilityRole="header" style={{ color: c.muted, fontSize: 13, fontWeight: "700" }}>Test steps · {state.step + 1} of {NATIVE_TEST_STEPS.length}{step.manual ? " · by hand" : ""}</Text>
          <ScrollView contentContainerStyle={{ gap: 10 }} keyboardShouldPersistTaps="handled">
            {showAll ? NATIVE_TEST_STEPS.map((s, i) =>
              <Pressable key={s.id} testID={`native-test-steps-item-${s.id}`} accessibilityRole="button" accessibilityState={{ selected: i === state.step }} accessibilityLabel={`Step ${i + 1}: ${s.title}`}
                onPress={() => { update(goToGuideStep(state, i)); setShowAll(false); }} style={{ minHeight: 44, justifyContent: "center", paddingVertical: 6 }}>
                <Text style={{ color: c.ink, fontWeight: i === state.step ? "800" : "500", fontSize: 15 }}>{i + 1}. {s.title}</Text>
              </Pressable>) : <>
              <Text style={{ color: c.ink, fontSize: 20, fontWeight: "800" }}>{step.title}</Text>
              <Text style={{ color: c.ink, fontSize: 15, lineHeight: 22 }}>{step.body}</Text>
              {step.manual ? <Text style={{ color: c.warning, fontSize: 14, lineHeight: 20 }}>Do this yourself. The guide never submits, pays, generates, deletes or signs in for you.</Text> : null}
              {hint ? <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ color: c.warning, fontSize: 14, lineHeight: 20 }}>{hint}</Text> : null}
            </>}
          </ScrollView>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {!showAll ? <Btn id="native-test-steps-open" primary label={action.kind === "here" ? "You are here" : action.kind === "need-listing" ? "Open Rent" : "Open screen"} disabled={action.kind === "here"}
              onPress={() => { if (action.kind === "here") return; navigate(action.route); if (action.kind === "need-listing") setHint(action.hint); else update(minimiseGuide(state)); }} /> : null}
            <Btn id="native-test-steps-back" label="Back" disabled={state.step === 0} onPress={() => update(backGuideStep(state))} />
            <Btn id="native-test-steps-next" label={state.step === NATIVE_TEST_STEPS.length - 1 ? "Finish" : "Next"} onPress={() => update(nextGuideStep(state))} />
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Btn id="native-test-steps-all" label={showAll ? "Current step" : "All steps"} onPress={() => setShowAll(v => !v)} />
            <Btn id="native-test-steps-minimise" label="Minimise" onPress={() => update(minimiseGuide(state))} />
            <Btn id="native-test-steps-reset" label="Reset" onPress={() => { setShowAll(false); update(resetGuide()); }} />
          </View>
        </View>
      </View>
    </Modal>
  </>;
}
