import type { MobileRoute } from "../state/AppContext";

/** Route changes never own catalogue state; AppShell retains that mounted screen separately. */
export function pushRoute(stack: MobileRoute[], route: MobileRoute): MobileRoute[] {
  if (JSON.stringify(stack[stack.length - 1]) === JSON.stringify(route)) return stack;
  if (["catalogue", "create", "account", "about"].includes(route.name) && !(route.name === "create" && route.id)) {
    return [{ name: "catalogue" }, ...(route.name === "catalogue" ? [] : [route])];
  }
  return [...stack, route];
}
export function backRoute(stack: MobileRoute[]): MobileRoute[] {
  return stack.length > 1 ? stack.slice(0, -1) : [{ name: "catalogue" }];
}
