import React, { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { bookingsResponseSchema, notificationsResponseSchema, type Notification } from "@demo/contracts";
import { useApp } from "./state/AppContext";
import { useColors } from "./theme";
import { accountToday, buildAccountOverview, isOk, requestRows, type RequestTab } from "./lib/account";
import { MyListings } from "./MyListingsScreen";
import { AccountGate, AccountPage, Actions, Button, Card, Copy, useAccountAction, useAccountResource } from "./screens/account-ui";
import { AccountBookingRow } from "./screens/AccountBookingRow";
import { AccountWallet } from "./screens/AccountWallet";
import { AccountCity, AccountRemoval } from "./screens/AccountSettings";

export function AccountScreen() {
  return <AccountGate>{userId => <Account key={userId} userId={userId} />}</AccountGate>;
}
function Account({ userId }: { userId: string }) {
  const { user, revision, navigate, signOut, notify } = useApp();
  const c = useColors();
  const rentals = useAccountResource(userId, "/bookings", raw => bookingsResponseSchema.parse(raw).items, revision);
  const notes = useAccountResource(userId, "/notifications", raw => notificationsResponseSchema.parse(raw).items, revision);
  const [showNotes, setShowNotes] = useState(false);
  const [showOlder, setShowOlder] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const today = accountToday();
  const overview = rentals.data ? buildAccountOverview({ bookings: rentals.data, userId, today }) : null;
  const unread = notes.data?.filter(note => !note.readAt).length ?? 0;
  const incoming = rentals.data ? requestRows(rentals.data, userId, "incoming", today) : [];
  const outgoing = rentals.data ? requestRows(rentals.data, userId, "outgoing", today) : [];
  const bookings = rentals.data ? requestRows(rentals.data, userId, "bookings", today) : [];
  const history = rentals.data ? requestRows(rentals.data, userId, "history", today) : [];
  const groups: { tab: RequestTab; title: string; rows: typeof incoming; copy: string }[] = [
    { tab: "incoming", title: "Requests to review", rows: incoming, copy: "Approve to reserve dates. Owner earnings stay pending until the demo rental is completed." },
    { tab: "outgoing", title: "My requests", rows: outgoing, copy: "Waiting for a response, or a payment status check. Only owner approval reserves dates." },
    { tab: "bookings", title: "Bookings", rows: bookings, copy: "Your approved upcoming and ongoing demo rentals." },
  ];
  const refresh = () => { rentals.refresh(); notes.refresh(); };
  const logout = async () => {
    if (signingOut) return;
    setSigningOut(true); setSignOutError(null);
    try { await signOut(); } catch { const message = "Sign-out could not be confirmed. Reopen the app to recheck the session before continuing."; setSignOutError(message); notify(message); }
    finally { setSigningOut(false); }
  };
  return <AccountPage title="Your account" refreshing={rentals.loading || notes.loading} onRefresh={refresh}>
    <Card><Text style={{ color: c.ink, fontSize: 23, fontWeight: "600" }}>{user?.name}</Text><Copy small>{user?.email}</Copy><Copy small>Demo account · shared fictional data</Copy><Actions>
      <Button quiet label={`Notifications${unread ? ` · ${unread} unread` : ""}`} onPress={() => setShowNotes(value => !value)} />{unread > 0 && <View accessibilityLabel="Unread notifications" style={{ backgroundColor: c.error, height: 8, width: 8, borderRadius: 4 }} />}
      <Button quiet label={signingOut ? "Signing out…" : "Sign out"} disabled={signingOut} onPress={() => { void logout(); }} />
    </Actions>{signOutError && <Copy error>{signOutError}</Copy>}</Card>
    {showNotes && <Card title="Notifications">
      <Copy small>Opening this panel does not mark notifications read. Open a request or mark it read when you choose.</Copy>
      {notes.loading ? <Copy>Loading notifications…</Copy> : notes.error ? <><Copy error>{notes.error}</Copy><Button quiet label="Retry notifications" onPress={notes.refresh} /></> : !notes.data?.length ? <Copy>No notifications.</Copy> : <>{(showOlder ? notes.data : notes.data.slice(0, 2)).map(note => <NotificationRow key={note.id} note={note} userId={userId} />)}{notes.data.length > 2 && <Button quiet label={showOlder ? "Show fewer notifications" : `Show all ${notes.data.length} notifications`} onPress={() => setShowOlder(value => !value)} />}</>}
    </Card>}
    <View style={{ flexDirection: "row", gap: 12, flexWrap: "wrap" }}>{[
      { label: "Requests to review", tab: "incoming" as const, count: incoming.length },
      { label: "My requests", tab: "outgoing" as const, count: outgoing.length },
      { label: "Bookings", tab: "bookings" as const, count: bookings.length },
      { label: "History", tab: "history" as const, count: history.length },
    ].map(summary => <Pressable key={summary.tab} accessibilityRole="button" accessibilityLabel={`${summary.label}, ${rentals.data ? summary.count : "loading"}`} onPress={() => navigate({ name: "requests", tab: summary.tab })} style={{ flexBasis: "45%", flexGrow: 1, minHeight: 108, padding: 17, borderWidth: 1, borderColor: c.line, backgroundColor: c.surface, borderRadius: 23, justifyContent: "space-between", gap: 8 }}><Copy small>{summary.label}</Copy><Text style={{ fontSize: 26, fontWeight: "600", color: c.ink }}>{rentals.data ? summary.count : "—"}</Text></Pressable>)}</View>
    {rentals.loading ? <Card><Copy>Loading your rentals…</Copy></Card> : rentals.error ? <Card><Copy error>{rentals.error}</Copy><Button label="Retry rentals" onPress={rentals.refresh} /></Card> : groups.map(group => <Card key={group.tab} title={group.title}><Copy small>{group.copy}</Copy>{group.rows.length ? group.rows.slice(0, 2).map(booking => <AccountBookingRow key={booking.id} booking={booking} userId={userId} />) : <Copy>{group.tab === "incoming" ? "No requests to review." : group.tab === "outgoing" ? "No waiting requests." : "No upcoming or ongoing rentals."}</Copy>}<Button quiet label={`See ${group.title.toLowerCase()}${group.rows.length ? ` (${group.rows.length})` : ""}`} onPress={() => navigate({ name: "requests", tab: group.tab })} /></Card>)}
    {overview && overview.past.some(booking => booking.owner.id === userId && booking.ownerEarningsStatus === "pending") && <Card title="Rentals to complete"><Copy small>Explicitly complete a finished demo rental to release its persisted net earnings. No automatic owner credit on approval.</Copy>{overview.past.filter(booking => booking.owner.id === userId && booking.ownerEarningsStatus === "pending").slice(0, 2).map(booking => <AccountBookingRow key={booking.id} booking={booking} userId={userId} />)}</Card>}
    <Button quiet label={`View history${rentals.data ? ` (${history.length})` : ""}`} onPress={() => navigate({ name: "requests", tab: "history" })} />
    <AccountWallet userId={userId} pendingOre={overview?.pendingEarningsOre ?? null} />
    <MyListings userId={userId} preview />
    <Card title="Nearby demand"><Copy>See what people want to rent, or post a wanted request.</Copy><Actions><Button quiet label="Local demand" onPress={() => navigate({ name: "demand" })} /><Button quiet label="Post wanted request" onPress={() => navigate({ name: "wanted" })} /></Actions></Card>
    <AccountCity userId={userId} />
    <AccountRemoval userId={userId} />
  </AccountPage>;
}
function NotificationRow({ note, userId }: { note: Notification; userId: string }) {
  const { navigate } = useApp();
  const c = useColors();
  const action = useAccountAction(userId);
  const read = async (open: boolean) => {
    // A read is a server mutation and only happens for this deliberate button press.
    const done = note.readAt ? true : await action.run(`/notifications/${note.id}/read`, "POST", {}, raw => { if (!isOk(raw)) throw new Error("Notification was not marked read. Try again."); });
    if (done && open) navigate({ name: "request", id: note.bookingId });
  };
  return <View style={{ gap: 8, borderTopWidth: 1, borderColor: c.line, paddingTop: 12 }}><View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>{!note.readAt && <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: c.error }} />}<View style={{ flex: 1 }}><Copy strong>{note.title}</Copy></View></View><Copy>{note.body}</Copy><Copy small>{new Date(note.createdAt).toLocaleString()}</Copy>{action.error && <Copy error>{action.error}</Copy>}<Actions><Button quiet label="Open request" disabled={action.busy} onPress={() => { void read(true); }} />{!note.readAt && <Button quiet label="Mark read" disabled={action.busy} onPress={() => { void read(false); }} />}</Actions></View>;
}
