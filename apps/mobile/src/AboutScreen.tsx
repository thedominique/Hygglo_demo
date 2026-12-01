import { useState } from "react";
import { Image, Linking, Pressable, Text, View } from "react-native";
import { useApp } from "./state/AppContext";
import { useColors } from "./theme";
import { Body, Button, Card, ErrorNotice, Row, Screen, Title } from "./ui";
import { ABOUT_LINKS, ABOUT_SECTIONS, isAllowedAboutUrl, type Provider } from "./lib/aboutContent";

/* Official marks, unmodified rasters of the web SVGs (see assets/integrations/provenance.json). Always on a white chip: these are the light-surface variants. */
const MARKS: Record<Provider, { source: number; width: number; height: number; name: string }> = {
  swish: { source: require("./assets/integrations/swish-secondary-light.png"), width: 108, height: 33, name: "Swish" },
  openai: { source: require("./assets/integrations/openai-wordmark-black.png"), width: 80, height: 36, name: "OpenAI" },
};
function ProviderMark({ provider }: { provider: Provider }) {
  const m = MARKS[provider];
  return (
    <View style={{ backgroundColor: "#FFFFFF", borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6, alignSelf: "flex-start" }}>
      <Image source={m.source} style={{ width: m.width, height: m.height }} resizeMode="contain" accessibilityLabel={`${m.name} logo`} />
    </View>
  );
}

export function AboutScreen() {
  const { navigate } = useApp();
  const colors = useColors();
  const [open, setOpen] = useState<Record<string, boolean>>({ what: true });
  const [linkError, setLinkError] = useState("");
  const openLink = async (url: string) => {
    if (!isAllowedAboutUrl(url)) return;
    setLinkError("");
    try { await Linking.openURL(url); } catch { setLinkError("Could not open the link on this device."); }
  };
  return (
    <Screen>
      <Title>About</Title>
      <Body muted>A demo made by Dominique, inspired by Hygglo’s product, showcasing the features of a fictional rental marketplace.</Body>
      {ABOUT_SECTIONS.map(section => {
        const expanded = !!open[section.id];
        return (
          <Card key={section.id} style={{ gap: 8 }}>
            <Pressable accessibilityRole="button" accessibilityState={{ expanded }} accessibilityLabel={section.title}
              onPress={() => setOpen(o => ({ ...o, [section.id]: !expanded }))}
              style={{ minHeight: 44, flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <Text style={{ color: colors.ink, fontSize: 18, fontWeight: "700", flex: 1 }}>{section.title}</Text>
              <Text style={{ color: colors.muted, fontSize: 20 }}>{expanded ? "−" : "+"}</Text>
            </Pressable>
            {expanded ? (
              <View style={{ gap: 10 }}>
                {section.provider ? <ProviderMark provider={section.provider} /> : null}
                {section.paragraphs.map((p, i) => <Body key={i}>{p}</Body>)}
                {section.links?.map(l => <Button key={l.url} title={l.label} secondary onPress={() => void openLink(l.url)} />)}
              </View>
            ) : null}
          </Card>
        );
      })}
      <Card>
        <Text style={{ color: colors.ink, fontSize: 18, fontWeight: "700" }}>Go to</Text>
        <Row>
          <Button title="Catalogue" onPress={() => navigate({ name: "catalogue" })} />
          <Button title="Tests" secondary onPress={() => navigate({ name: "tests" })} />
          <Button title="Local demand" secondary onPress={() => navigate({ name: "demand" })} />
        </Row>
        <Text style={{ color: colors.ink, fontSize: 18, fontWeight: "700" }}>External links</Text>
        <Body muted>These open in your browser.</Body>
        {ABOUT_LINKS.map(l => <Button key={l.url} title={l.label} secondary onPress={() => void openLink(l.url)} />)}
        {linkError ? <ErrorNotice message={linkError} /> : null}
      </Card>
    </Screen>
  );
}
export default AboutScreen;
