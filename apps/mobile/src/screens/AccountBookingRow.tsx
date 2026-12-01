import React, { useEffect, useState } from "react";
import { Alert, Text, View } from "react-native";
import { bookingSchema, type Booking } from "@demo/contracts";
import { useApp } from "../state/AppContext";
import { useColors } from "../theme";
import { accountToday, bookingTiming, canComplete, oreLabel, ownerNote, rentalStatus, responseTimeLeft } from "../lib/account";
import { Actions, Button, Copy, useAccountAction } from "./account-ui";

/** No payer transaction/refund details on account overview or request lists. */
export function AccountBookingRow({ booking: b, userId }: { booking: Booking; userId: string }) {
  const { navigate } = useApp();
  const c = useColors();
  const action = useAccountAction(userId);
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(timer); }, []);
  const today = accountToday(new Date(now));
  const owner = b.owner.id === userId;
  const decide = (decision: "approve" | "decline" | "complete") => {
    const label = decision === "approve" ? "Approve request" : decision === "decline" ? "Decline request" : "Complete demo rental";
    const description = decision === "approve" ? "Confirm these dates? Other funded requests for overlapping dates will be declined and refunded (simulated). Owner earnings stay pending until completion."
      : decision === "decline" ? "Decline this demo request? Its original payment is refunded (simulated), and any wallet contribution is restored."
      : "Mark this fictional rental completed and release the persisted net earnings to your demo wallet? No real money moves.";
    Alert.alert(label, description, [{ text: "Cancel", style: "cancel" }, { text: label, style: decision === "decline" ? "destructive" : "default", onPress: () => { void action.run(`/bookings/${b.id}/${decision}`, "POST", {}, raw => bookingSchema.parse(raw)); } }]);
  };
  const remaining = responseTimeLeft(b.holdExpiresAt, now);
  return <View style={{ gap: 9, borderBottomWidth: 1, borderColor: c.line, paddingVertical: 13 }}>
    <Text style={{ color: c.ink, fontSize: 18, fontWeight: "600" }}>{b.listingTitle}</Text>
    <Copy>{b.startDate} → {b.endDate} · {b.days} {b.days === 1 ? "day" : "days"}</Copy>
    <Copy small>{owner ? `From ${b.renter.name}` : `Owner: ${b.owner.name}`} · {oreLabel(b.totalOre)} total</Copy>
    <View style={{ alignSelf: "flex-start", backgroundColor: c.field, borderRadius: 999, paddingHorizontal: 11, paddingVertical: 6 }}><Text style={{ color: c.ink, fontSize: 13, fontWeight: "600" }}>{rentalStatus(b, today)}</Text></View>
    {(b.status === "pending_approval" || b.status === "pending_payment") && <Copy small>{remaining}</Copy>}
    {owner && b.status === "pending_payment" && <Copy small>Waiting for payment confirmation. No dates are reserved yet.</Copy>}
    {bookingTiming(b, today) ? <Copy strong>{bookingTiming(b, today)}</Copy> : null}
    {ownerNote(b, userId) ? <Copy small>{ownerNote(b, userId)}</Copy> : null}
    {!owner && b.status === "pending_approval" && <Copy small>Waiting for the owner. Only owner approval reserves the dates.</Copy>}
    {action.error && <Copy error>{action.error}</Copy>}
    <Actions>
      <Button quiet label="View request" onPress={() => navigate({ name: "request", id: b.id })} />
      {owner && b.status === "pending_approval" && <><Button label={action.busy ? "Working…" : "Approve"} disabled={action.busy || remaining === "Expired"} onPress={() => decide("approve")} /><Button label="Decline" quiet danger disabled={action.busy} onPress={() => decide("decline")} /></>}
      {canComplete(b, userId) && <Button label={action.busy ? "Completing…" : "Complete demo rental"} disabled={action.busy} onPress={() => decide("complete")} />}
    </Actions>
  </View>;
}
