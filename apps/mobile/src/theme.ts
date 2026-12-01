import { useColorScheme } from "react-native";

export const lightColors = {
  paper: "#f2f2f2", surface: "#ffffff", ink: "#111111", muted: "#606060", line: "#dedede",
  primary: "#111111", onPrimary: "#ffffff", warning: "#795510", success: "#235e40", error: "#a02828", field: "#f7f7f7",
} as const;
export type Colors = { [Key in keyof typeof lightColors]: string };
export const darkColors: Colors = {
  paper: "#151515", surface: "#222222", ink: "#f6f6f6", muted: "#b5b5b5", line: "#424242",
  primary: "#f6f6f6", onPrimary: "#111111", warning: "#e7c16e", success: "#8bd4a6", error: "#ffa5a5", field: "#2b2b2b",
};
export function useColors() { return useColorScheme() === "dark" ? darkColors : lightColors; }
/** Compatibility for older primitives; new screens use useColors for dynamic dark mode. */
export const palette = { ...lightColors, green: lightColors.primary, onGreen: lightColors.onPrimary, orange: lightColors.muted, noticeBackground: lightColors.paper };
