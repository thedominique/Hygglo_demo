"use client";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
/** Capability page must not mount session readers, private headers, tours or tracking. */
export function PaymentPageBoundary({ children, site }: { children: ReactNode; site: ReactNode }) {
  return usePathname() === "/pay" ? children : site;
}
