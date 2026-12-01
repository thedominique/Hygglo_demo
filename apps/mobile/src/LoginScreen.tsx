import { useRef, useState } from "react";
import { rentalRegisterSchema } from "@demo/contracts";
import { View } from "react-native";
import { useApp } from "./state/AppContext";
import { MarketError, marketRequest } from "./lib/market";
import { Body, Button, Card, ErrorNotice, Field, Row, Screen, Title } from "./ui";

// Public fictional fixtures, identical to the website; never personal credentials.
const DEMO_ACCOUNTS = [
  { name: "Anna Lind", email: "anna@demo.example", password: "Demo-Anna-2026!", owns: "Tools" },
  { name: "Erik Berg", email: "erik@demo.example", password: "Demo-Erik-2026!", owns: "Outdoors" },
  { name: "Sara Holm", email: "sara@demo.example", password: "Demo-Sara-2026!", owns: "Events and cameras" },
  { name: "Maja Nordin", email: "maja@demo.example", password: "Demo-Maja-2026!", owns: "Mixed catalogue" },
  { name: "Oskar Nilsson", email: "oskar@demo.example", password: "Demo-Oskar-2026!", owns: "Mixed catalogue" },
];
export function LoginScreen() {
  const { user, signIn, signOut, refreshSession, goBack, navigate } = useApp();
  const [register, setRegister] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const locked = useRef(false);
  async function submit(rawEmail = email, rawPassword = password, create = register) {
    if (locked.current) return;
    if (create && !rentalRegisterSchema.safeParse({ name, email: rawEmail, password: rawPassword }).success) {
      setError("Use a fictional name (at least 2 characters), a valid demo email and a password of at least 10 characters."); return;
    }
    locked.current = true; setPending(true); setError("");
    try {
      if (create) {
        await marketRequest("/auth/register", { method: "POST", body: { name: name.trim(), email: rawEmail.trim(), password: rawPassword } });
        await refreshSession();
      } else await signIn(rawEmail, rawPassword);
      setPassword(""); goBack();
    } catch (e) {
      setError(e instanceof MarketError && e.status === 401 ? "Email or password is incorrect."
        : e instanceof MarketError && e.code === "registration_unavailable" ? "That demo email is already in use. Try signing in instead."
        : e instanceof Error ? e.message : "Could not sign in. Please try again.");
    } finally { locked.current = false; setPending(false); }
  }
  return <Screen><Title>{register ? "Create demo account" : "Sign in"}</Title><Body muted>Sign in to book and list items. Browsing the catalogue never needs an account.</Body>
    <Card><Body>Shared fictional demo accounts. Do not enter real personal data or reuse a real password. Anyone using these accounts can see their demo content.</Body></Card>
    {user ? <Card><Body>Signed in as {user.name} ({user.email}).</Body><Button title="Continue to account" onPress={() => navigate({ name: "account" })} /><Button title="Sign out" secondary disabled={pending} onPress={() => { setPending(true); void signOut().catch(e => setError(e instanceof Error ? e.message : "Could not sign out.")).finally(() => setPending(false)); }} /></Card> : <>
      {!register ? <Card><Body>Choose a demo account to sign in instantly</Body>{DEMO_ACCOUNTS.map(account => <View key={account.email} style={{ gap: 4 }}><Button title={account.name} secondary disabled={pending} onPress={() => { setEmail(account.email); void submit(account.email, account.password, false); }} /><Body muted>{account.email} · {account.owns}</Body></View>)}</Card> : null}
      <Card>{error ? <ErrorNotice message={error} /> : null}{register ? <Field label="Fictional name" value={name} onChangeText={setName} editable={!pending} maxLength={80} autoComplete="name" /> : null}
        <Field label="Email" value={email} onChangeText={setEmail} editable={!pending} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} autoComplete="username" maxLength={254} />
        <Field label="Password" value={password} onChangeText={setPassword} editable={!pending} secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete={register ? "new-password" : "current-password"} maxLength={200} onSubmitEditing={() => { void submit(); }} />
        <Button title={register ? "Create demo account" : "Sign in"} loading={pending} disabled={!email.trim() || !password || (register && name.trim().length < 2)} onPress={() => { void submit(); }} />
      </Card><Row><Button title={register ? "Already have an account? Sign in" : "Create a fictional account"} secondary disabled={pending} onPress={() => { setRegister(value => !value); setError(""); setPassword(""); }} /></Row>
    </>}
    <Button title="Back to browsing" secondary disabled={pending} onPress={() => navigate({ name: "catalogue" })} />
  </Screen>;
}
