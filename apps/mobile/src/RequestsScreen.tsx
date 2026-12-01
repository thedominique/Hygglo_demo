import React, { useState } from "react";
import { bookingsResponseSchema } from "@demo/contracts";
import { useApp } from "./state/AppContext";
import { accountToday, requestRows, requestTabLabel, requestTabs, type RequestTab } from "./lib/account";
import { AccountGate, AccountPage, Actions, Button, Card, Copy, useAccountResource } from "./screens/account-ui";
import { AccountBookingRow } from "./screens/AccountBookingRow";

export function RequestsScreen({ tab = "incoming" }: { tab?: RequestTab }) {
  return <AccountGate>{userId => <Requests key={`${userId}:${tab}`} userId={userId} initial={tab} />}</AccountGate>;
}
function Requests({ userId, initial }: { userId: string; initial: RequestTab }) {
  const { revision } = useApp();
  const [tab, setTab] = useState<RequestTab>(initial);
  const resource = useAccountResource(userId, "/bookings", raw => bookingsResponseSchema.parse(raw).items, revision);
  const rows = resource.data ? requestRows(resource.data, userId, tab, accountToday()) : [];
  return <AccountPage title="Your rentals" refreshing={resource.loading} onRefresh={resource.refresh}>
    <Actions>{requestTabs.map(value => <Button key={value} label={requestTabLabel[value]} quiet={value !== tab} onPress={() => setTab(value)} />)}</Actions>
    <Card title={requestTabLabel[tab]}>
      <Copy>{tab === "incoming" ? "Requests for your items. Approving a funded request reserves dates; earnings stay pending until completion." : tab === "outgoing" ? "Your requests waiting for owner approval, or a payment status check." : tab === "bookings" ? "Approved upcoming and ongoing demo rentals." : "Completed, ended, declined, cancelled, expired and failed requests."}</Copy>
      {resource.loading ? <Copy>Loading your rentals…</Copy> : resource.error ? <><Copy error>{resource.error}</Copy><Button label="Try again" onPress={resource.refresh} /></> : rows.length === 0 ? <Copy>No {tab === "incoming" ? "requests to review" : tab === "outgoing" ? "waiting requests" : tab === "bookings" ? "upcoming or ongoing rentals" : "rental history"}.</Copy> : rows.map(b => <AccountBookingRow key={b.id} booking={b} userId={userId} />)}
    </Card>
  </AccountPage>;
}
