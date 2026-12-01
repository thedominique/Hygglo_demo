"use client";

import type { ReactNode } from "react";
import { TamaguiProvider } from "tamagui";
import config from "../tamagui.config";
import { LocationProvider } from "./location-provider";
import { CurrencyProvider } from "./currency-provider";
import { FormValidation } from "./form-validation";

/** React 19 supports Tamagui's server-rendered runtime style tags in App Router. */
export function Providers({ children }: { children: ReactNode }) {
  return <TamaguiProvider config={config} defaultTheme="light"><LocationProvider><CurrencyProvider><FormValidation />{children}</CurrencyProvider></LocationProvider></TamaguiProvider>;
}
