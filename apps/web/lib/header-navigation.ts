/** Only unmodified same-page navigation is a scroll-to-top action.
 * Leave new routes, fragments, external links and browser tab/window gestures alone.
 * Comparing pathname deliberately preserves the current catalogue query and card state.
 */
export function isCurrentPageNavigation(
  event: { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; defaultPrevented: boolean },
  href: string,
  current: string,
  target?: string | null,
): boolean {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || (target && target !== "_self")) return false;
  const here = new URL(current);
  const destination = new URL(href, here);
  return destination.origin === here.origin && destination.pathname === here.pathname && !destination.hash;
}

export function navigationScrollBehavior(reducedMotion: boolean): ScrollBehavior {
  return reducedMotion ? "instant" : "smooth";
}

/** An unmodified same-origin click to a different pathname: a client route change that gets the short enter fade.
 * Same-page links (handled as scroll-to-top) and fragments are excluded.
 */
export function isRouteChangeNavigation(
  event: { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; defaultPrevented: boolean },
  href: string,
  current: string,
  target?: string | null,
): boolean {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || (target && target !== "_self")) return false;
  const here = new URL(current);
  const destination = new URL(href, here);
  return destination.origin === here.origin && destination.pathname !== here.pathname;
}

/** Enter-fade length for the incoming page; none with reduced motion. Kept short so it never stands in for loading. */
export const ROUTE_ENTER_MS = 220;
export function routeEnterDuration(reducedMotion: boolean): number {
  return reducedMotion ? 0 : ROUTE_ENTER_MS;
}
