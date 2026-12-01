import React, { useEffect, useRef, useState } from "react";
import { Modal, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import * as Location from "expo-location";
import { profileLocationSchema, profileLocationUpdateSchema, type ProfileLocationUpdate } from "@demo/contracts";
import { nearestCatalogueCity } from "../../../web/lib/catalogue-pager";
import { useApp } from "../state/AppContext";
import { useColors } from "../theme";
import { accountError, isOk } from "../lib/account";
import { Actions, Button, Card, Copy, s, useAccountAction, useAccountResource } from "./account-ui";

export function AccountCity({ userId }: { userId: string }) {
  const { revision, user, sessionLoading } = useApp();
  const resource = useAccountResource(userId, "/profile-location", raw => profileLocationSchema.parse(raw), revision);
  const action = useAccountAction(userId);
  const [chooser, setChooser] = useState(false);
  const [query, setQuery] = useState("");
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const c = useColors();
  const active = useRef(true);
  const locateBusy = useRef(false);
  const live = useRef({ id: user?.id, loading: sessionLoading }); live.current = { id: user?.id, loading: sessionLoading };
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const alive = () => active.current && live.current.id === userId && !live.current.loading;
  const update = async (input: ProfileLocationUpdate) => {
    if (!alive()) return;
    setError(null); setSaved(false);
    if (await action.run("/profile-location", "PUT", profileLocationUpdateSchema.parse(input), raw => profileLocationSchema.parse(raw))) { if (alive()) { setSaved(true); setChooser(false); } }
  };
  const locate = async () => {
    if (locateBusy.current || action.busy || resource.loading || !alive()) return;
    locateBusy.current = true; setLocating(true); setError(null); setSaved(false);
    try {
      const permission = await Location.requestForegroundPermissionsAsync();
      if (!alive()) return;
      if (permission.status !== "granted") throw new Error("Location permission was not granted. You can choose a city instead.");
      // Coordinates stay in this stack only: only a supported coarse city is sent or saved.
      const position = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Lowest });
      if (!alive()) return;
      const deviceCity = nearestCatalogueCity({ latitude: position.coords.latitude, longitude: position.coords.longitude });
      if (!deviceCity) throw new Error("Could not find a supported city. Choose a city manually.");
      await update({ deviceCity });
    } catch (failure) { if (alive()) setError(accountError(failure)); }
    finally { locateBusy.current = false; if (alive()) setLocating(false); }
  };
  const busy = action.busy || locating || resource.loading;
  const choices = (resource.data?.cities ?? []).filter(city => city.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())).slice(0, 50);
  return <Card title="Your city">
    <Copy small>Optional. Your chosen profile city takes priority over saved device city, active listings and completed rental suggestions.</Copy>
    {resource.loading ? <Copy>Loading your city…</Copy> : resource.error ? <Copy error>{resource.error}</Copy> : resource.data && <>
      <Copy strong>{resource.data.city ? `Using ${resource.data.city}` : "No city chosen or inferred"}</Copy>
      <Copy small>{resource.data.city ? `${resource.data.source === "manual" ? "Profile city" : resource.data.source === "device" ? "Saved device city" : `${resource.data.source} suggestion`} · ${resource.data.confidence} confidence` : "You can leave this empty."}</Copy>
      {resource.data.mismatch && <Copy small>Your saved device city is {resource.data.deviceCity}. Your chosen profile city remains {resource.data.manualCity}; suggestions never replace it.</Copy>}
      <Actions><Button quiet label="Choose profile city" disabled={busy} onPress={() => { setQuery(""); setChooser(true); }} />{resource.data.manualCity && <Button quiet label="Clear profile city" disabled={busy} onPress={() => { void update({ manualCity: null }); }} />}</Actions>
      <Actions><Button quiet label={locating ? "Finding city…" : "Use my location"} disabled={busy} onPress={() => { void locate(); }} />{resource.data.deviceCity && <Button quiet label="Clear saved device city" disabled={busy} onPress={() => { void update({ deviceCity: null }); }} />}</Actions>
      <Copy small>Location permission is requested only when you tap. Coordinates are never stored or sent; only the nearest supported city is saved until you change or clear it.</Copy>
    </>}
    {(error || action.error) && <Copy error>{error ?? action.error}</Copy>}{saved && <Copy>City preference saved.</Copy>}
    <Button quiet label="Refresh city" disabled={busy} onPress={resource.refresh} />
    <Modal visible={chooser} transparent animationType="fade" onRequestClose={() => { if (!action.busy) setChooser(false); }}>
      <View style={{ flex: 1, justifyContent: "center", padding: 24, backgroundColor: "rgba(0,0,0,0.5)" }}><Card title="Choose profile city"><TextInput accessibilityLabel="Search supported cities" value={query} onChangeText={setQuery} style={[s.input, { color: c.ink, borderColor: c.line, backgroundColor: c.field }]} placeholder="Search cities" placeholderTextColor={c.muted} /><ScrollView style={{ maxHeight: 320 }} contentContainerStyle={{ gap: 8 }}>{choices.map(city => <Button key={city} quiet label={city} disabled={action.busy} onPress={() => { void update({ manualCity: city }); }} />)}{choices.length === 0 && <Copy>No supported city matches.</Copy>}</ScrollView>{action.error && <Copy error>{action.error}</Copy>}<Button quiet label="Cancel" disabled={action.busy} onPress={() => setChooser(false)} /></Card></View>
    </Modal>
  </Card>;
}

export function AccountRemoval({ userId }: { userId: string }) {
  const { refreshSession, navigate, notify } = useApp();
  const [open, setOpen] = useState(false);
  const [checked, setChecked] = useState(false);
  const action = useAccountAction(userId);
  const c = useColors();
  const [sessionError, setSessionError] = useState<string | null>(null);
  const remove = async () => {
    if (!checked) return;
    const result = await action.run("/auth/account", "DELETE", undefined, raw => { if (!isOk(raw)) throw new Error("Deletion was not confirmed. Refresh your account before retrying."); });
    if (result) {
      setOpen(false);
      notify("Your demo account was deleted and its listings were removed.");
      try { await refreshSession(); navigate({ name: "catalogue" }); }
      catch { const message = "Your account was deleted, but the session could not be refreshed. Reopen the app before signing in again."; setSessionError(message); notify(message); }
    }
  };
  return <Card title="Delete account">
    <Copy>Permanently close your demo account and remove its listings. This cannot be undone.</Copy>
    {sessionError && <Copy error>{sessionError}</Copy>}
    <Button quiet danger label="Delete account…" onPress={() => { setChecked(false); action.clearError(); setOpen(true); }} />
    <Modal visible={open} transparent animationType="fade" onRequestClose={() => { if (!action.busy) setOpen(false); }}>
      <View style={{ flex: 1, justifyContent: "center", backgroundColor: "rgba(0,0,0,0.5)", padding: 24 }}><Card title="Delete your demo account?">
        <Copy>You will be signed out and all your listings will leave the catalogue. Pending requests for your listings are declined and refunded (simulated).</Copy>
        <Copy>Finish confirmed rentals, settle your wallet and cancel your own pending requests first. The server will block deletion while these remain unresolved.</Copy>
        <Pressable accessibilityRole="checkbox" accessibilityState={{ checked }} disabled={action.busy} onPress={() => setChecked(value => !value)} style={{ minHeight: 48, flexDirection: "row", alignItems: "center", gap: 12 }}><View style={{ width: 24, height: 24, borderRadius: 6, borderWidth: 1, borderColor: c.ink, backgroundColor: checked ? c.primary : c.surface, justifyContent: "center", alignItems: "center" }}><Text style={{ color: c.onPrimary }}>{checked ? "✓" : ""}</Text></View><View style={{ flex: 1 }}><Copy>I understand my account and listings will be removed.</Copy></View></Pressable>
        {action.error && <Copy error>{action.error}</Copy>}
        <Actions><Button quiet label="Keep account" disabled={action.busy} onPress={() => setOpen(false)} /><Button danger label={action.busy ? "Deleting…" : "Confirm account deletion"} disabled={action.busy || !checked} onPress={() => { void remove(); }} /></Actions>
      </Card></View>
    </Modal>
  </Card>;
}
