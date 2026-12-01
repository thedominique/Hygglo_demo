import { StatusBar } from "expo-status-bar";
import { useColorScheme } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { TamaguiProvider } from "tamagui";
import config from "./tamagui.config";
import { AppShell } from "./src/AppShell";
import { AppProvider } from "./src/state/AppContext";

export default function App() {
  const dark = useColorScheme() === "dark";
  return (
    <SafeAreaProvider>
      <TamaguiProvider config={config} defaultTheme={dark ? "dark" : "light"}>
        <StatusBar style={dark ? "light" : "dark"} />
        <AppProvider><AppShell /></AppProvider>
      </TamaguiProvider>
    </SafeAreaProvider>
  );
}
