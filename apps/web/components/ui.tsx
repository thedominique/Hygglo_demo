"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { Button, Card, Text, YStack, type ButtonProps } from "tamagui";

// Tamagui 3 primitives are minimal by default. Keep the demo identity while
// establishing reusable components for a future shared web/native design system.
export function CatalogueCard({ children }: { children: ReactNode }) {
  return <Card render="article" className="listing-card">{children}</Card>;
}

export function CardContent({ children }: { children: ReactNode }) {
  return <YStack className="card-content">{children}</YStack>;
}

export function CatalogueText({ children, className }: { children: ReactNode; className: string }) {
  return <Text render="p" className={className}>{children}</Text>;
}

export function ActionButton({ children, ...props }: ButtonProps) {
  return <Button {...props} className="search-button">{children}</Button>;
}

export function ClearFiltersLink() {
  // Also clear unsent edits when already on /: a hash-only Link navigation
  // does not remount the form. Applied filters reset via the form's route key.
  return <Link prefetch={true} className="clear-link" href="/#catalogue" onClick={(event) => event.currentTarget.closest("form")?.reset()}>Clear filters</Link>;
}
