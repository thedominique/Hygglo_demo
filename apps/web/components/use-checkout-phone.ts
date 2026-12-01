"use client";
import { useEffect, useState } from "react";

/**
 * The demo mobile number is a client-only dummy. It is asked for only on a
 * phone, never persisted or transmitted. Heuristic (documented limits): the
 * primary pointer is coarse AND cannot hover AND the device's physical short
 * side is at most PHONE_MAX_SHORT_SIDE CSS px (orientation independent, so
 * landscape phones still count). A narrow desktop window with a mouse is
 * never a phone. Tablets (short side >= 600) are excluded. Limits: a phone in
 * desktop-site mode, or a touch-only kiosk that reports a phone-size screen,
 * can be misclassified; screen size is user-agent reported.
 */
export const PHONE_MAX_SHORT_SIDE = 500;
export type PhoneSignals = { coarse: boolean; noHover: boolean; shortSide: number };
export function isPhoneDevice(s: PhoneSignals): boolean {
  return s.coarse && s.noHover && s.shortSide > 0 && s.shortSide <= PHONE_MAX_SHORT_SIDE;
}
export function readPhoneSignals(w: Window): PhoneSignals {
  const m = (q: string) => typeof w.matchMedia === "function" && w.matchMedia(q).matches;
  const sides = [w.screen?.width, w.screen?.height].filter((n): n is number => typeof n === "number" && n > 0);
  return { coarse: m("(pointer: coarse)"), noHover: m("(hover: none)"), shortSide: sides.length ? Math.min(...sides) : 0 };
}

/** False on the server and first client render; true only on a phone. */
export function useCheckoutPhoneRequired(): boolean {
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    const update = () => setPhone(isPhoneDevice(readPhoneSignals(window)));
    update();
    const lists = ["(pointer: coarse)", "(hover: none)"].map(q => window.matchMedia?.(q)).filter(Boolean) as MediaQueryList[];
    for (const l of lists) l.addEventListener?.("change", update);
    return () => { for (const l of lists) l.removeEventListener?.("change", update); };
  }, []);
  return phone;
}
