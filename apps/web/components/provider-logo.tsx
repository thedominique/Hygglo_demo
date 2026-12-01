/* Official provider marks, unmodified files under /integrations (height only, aspect kept).
 * Shown on a fixed white chip (see .hd-provider-logo) so the light-surface variants are correct in both themes.
 * Decorative: the adjacent text already names the provider. Never recolour, crop or redraw. */
const MARKS = {
  swish: { src: "/integrations/swish-secondary-light.svg", width: 59, height: 18 },
  openai: { src: "/integrations/openai-wordmark-black.svg", width: 45, height: 20 },
} as const;

export function ProviderLogo({ provider, className }: { provider: keyof typeof MARKS; className?: string }) {
  const m = MARKS[provider];
  return (
    <span className={`hd-provider-logo ${className ?? ""}`.trim()} data-provider-logo={provider} aria-hidden="true">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img data-brand-logo src={m.src} alt="" width={m.width} height={m.height} decoding="async" draggable={false} />
    </span>
  );
}
