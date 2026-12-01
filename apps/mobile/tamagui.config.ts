import { defaultConfig } from "@tamagui/config/v6";
import { createTamagui } from "tamagui";

// Same base configuration as apps/web so tokens stay shareable across web and native.
const config = createTamagui(defaultConfig);

export type AppConfig = typeof config;
declare module "tamagui" {
  interface TamaguiCustomConfig extends AppConfig {}
}

export default config;
