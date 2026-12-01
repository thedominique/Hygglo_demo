import { defaultConfig } from "@tamagui/config/v6";
import { createTamagui } from "tamagui";

// The demo has one theme; dark widgets use explicit application CSS. Keeping
// the full preset emits hundreds of unused theme rules on every document.
const config = createTamagui({ ...defaultConfig, themes: { light: defaultConfig.themes.light } });

export type AppConfig = typeof config;
declare module "tamagui" {
  interface TamaguiCustomConfig extends AppConfig {}
}

export default config;
