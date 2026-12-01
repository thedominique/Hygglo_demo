import { useState } from "react";
import { Text } from "react-native";
import { useApp } from "./state/AppContext";
import { useColors } from "./theme";
import { Body, Button, Card, Chip, EmptyState, ErrorNotice, Loading, Row, Screen, Title } from "./ui";
import { useRemote } from "./useRemote";
import { demandPath, diagnosticLines, groupStatus, groupSummary, lastSeen, parseDemand, parseProfileLocation } from "./lib/demandView";

export function DemandScreen() {
  const { user, sessionLoading, navigate, revision } = useApp();
  const colors = useColors();
  const signedIn = !!user;
  const profile = useRemote(signedIn ? "/profile-location" : null, parseProfileLocation, [revision, user?.id]);
  const profileCity = profile.state.status === "ready" ? profile.state.data.city : null;
  const [scope, setScope] = useState<"mine" | "all">("mine");
  const profileSettled = profile.state.status !== "loading";
  const city = scope === "mine" ? profileCity : null;
  const demand = useRemote(signedIn && profileSettled ? demandPath(city) : null, parseDemand, [revision, user?.id]);

  if (sessionLoading) return <Screen><Title>Local demand</Title><Loading /></Screen>;
  return (
    <Screen>
      <Title>Local demand</Title>
      <Card>
        <Body>Shared demo aggregates from fixed keyword rules (rules-v1), no AI and no raw search text. Only searches a signed-in demo account ran on purpose count: one per account, request and city per day, over the last 30 days.</Body>
        <Body muted>A group is suggested only when at least 3 distinct demo accounts asked for it. Accounts are shared by testers, so counts are accounts, not people. Nothing is posted or published automatically.</Body>
      </Card>
      {!signedIn ? (
        <EmptyState title="Sign in to view demand" body="Demand is shown to signed-in demo accounts only.">
          <Button title="Sign in" onPress={() => navigate({ name: "login" })} />
        </EmptyState>
      ) : (
        <>
          <Row>
            <Chip label={profileCity ? `Your city: ${profileCity}` : "Your city"} selected={scope === "mine"} onPress={() => setScope("mine")} />
            <Chip label="All cities" selected={scope === "all"} onPress={() => setScope("all")} />
          </Row>
          {profile.state.status === "error" ? <Body muted>Your profile city could not be loaded, so all cities are shown. {profile.state.message}</Body> : null}
          {scope === "mine" && profileSettled && !profileCity ? <Body muted>No profile city is set yet, so all cities are shown.</Body> : null}
          {demand.state.status === "loading" || !profileSettled ? <Loading label="Loading demand…" /> : null}
          {demand.state.status === "error" ? <Card><ErrorNotice message={demand.state.message} /><Button title="Retry" onPress={demand.retry} /></Card> : null}
          {demand.state.status === "ready" ? (() => {
            const d = demand.state.data;
            return (
              <>
                <Body muted>{d.scope === "city" && d.city ? `Showing ${d.city}` : "Showing all cities"} · {d.total} {d.total === 1 ? "group" : "groups"}</Body>
                {d.items.length === 0 ? <EmptyState title="No demand yet" body="No group has been recorded for this view. Searches that find nothing appear here once signed-in accounts make them." /> : null}
                {d.items.map(g => (
                  <Card key={`${g.intentId}-${g.city}`}>
                    <Text style={{ color: colors.ink, fontSize: 18, fontWeight: "700" }}>{g.label}</Text>
                    <Body muted>{g.city}{g.category ? ` · ${g.category}` : ""} · last seen {lastSeen(g.lastSeenAt)}</Body>
                    <Body>{groupSummary(g)}</Body>
                    <Body muted>{groupStatus(g)}</Body>
                    {g.explanation ? <Body muted>{g.explanation}</Body> : null}
                  </Card>
                ))}
                {d.diagnostics.searches.length ? (
                  <Card>
                    <Text style={{ color: colors.ink, fontSize: 16, fontWeight: "700" }}>Search outcomes</Text>
                    {diagnosticLines(d).map(l => <Body key={l} muted>{l}</Body>)}
                  </Card>
                ) : null}
                <Body muted>{d.methodology.description}</Body>
              </>
            );
          })() : null}
        </>
      )}
      <Card>
        <Row>
          <Button title="Post a wanted request" onPress={() => navigate({ name: "wanted" })} />
          <Button title="Catalogue" secondary onPress={() => navigate({ name: "catalogue" })} />
          <Button title="Account" secondary onPress={() => navigate({ name: "account" })} />
        </Row>
      </Card>
    </Screen>
  );
}
export default DemandScreen;
