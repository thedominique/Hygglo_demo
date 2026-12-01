import type { HTMLAttributes } from "react";

/** Decorative placeholder; give its loading region one accessible status label. */
export function Skeleton({ className = "", ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div {...props} aria-hidden="true" className={`hd-skeleton ${className}`} />;
}
