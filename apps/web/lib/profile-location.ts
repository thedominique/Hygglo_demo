import { profileCitySchema, profileLocationSchema, profileLocationUpdateSchema, type ProfileLocation, type ProfileLocationUpdate } from "@demo/contracts";
import { marketRequest } from "./market-client";
import { nearestCatalogueCity } from "./catalogue-pager";
import { requestBrowserLocation } from "./currency-location";

export type ProfileLocationState = { location: ProfileLocation | null; loading: boolean; error: string | null };
export type ProfileLocationTransport = (userId: string, input: ProfileLocationUpdate | undefined, signal: AbortSignal) => Promise<unknown>;
export const profileLocationRequest: ProfileLocationTransport = (userId, input, signal) => marketRequest("/profile-location", {
  method: input ? "PUT" : "GET", headers: { "X-Demo-Expected-User": userId }, signal,
  ...(input ? { body: JSON.stringify(profileLocationUpdateSchema.parse(input)) } : {}),
});

/** Validation failures are never user copy; transport/account errors keep their own short message. */
export function profileLocationErrorMessage(error: unknown): string {
  if (error instanceof Error && error.name !== "ZodError" && !("issues" in error)) return error.message || "Could not load your city. Try again.";
  return "Could not load your city. Try again.";
}

/** Per identity and per mount; never stores private evidence or location in browser storage. */
export class ProfileLocationLoader {
  private state: ProfileLocationState = { location: null, loading: false, error: null };
  private listeners = new Set<() => void>();
  private controller: AbortController | null = null;
  private generation = 0;
  constructor(private userId: string | null, private transport: ProfileLocationTransport = profileLocationRequest) {}
  snapshot = (): ProfileLocationState => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private publish(state: ProfileLocationState) { this.state = state; this.listeners.forEach(listener => listener()); }
  cancel = () => { this.generation += 1; this.controller?.abort(); this.controller = null; };
  refresh = () => this.request();
  update = (input: ProfileLocationUpdate) => this.request(profileLocationUpdateSchema.parse(input));
  private async request(input?: ProfileLocationUpdate): Promise<boolean> {
    if (!this.userId) return false;
    this.cancel();
    const version = this.generation;
    const controller = new AbortController();
    this.controller = controller;
    this.publish({ ...this.state, loading: true, error: null });
    try {
      const location = profileLocationSchema.parse(await this.transport(this.userId, input, controller.signal));
      if (version !== this.generation || controller.signal.aborted) return false;
      this.publish({ location, loading: false, error: null });
      return true;
    } catch (error) {
      if (version !== this.generation || controller.signal.aborted) return false;
      // Session/account errors must remove old private evidence, not keep displaying it.
      this.publish({ location: null, loading: false, error: profileLocationErrorMessage(error) });
      return false;
    } finally { if (this.controller === controller) this.controller = null; }
  }
}

/** The only geolocation entry point; callers invoke it from an explicit click. */
export async function requestProfileDeviceCity(geolocation: Pick<Geolocation, "getCurrentPosition"> | undefined) {
  const coords = await requestBrowserLocation(geolocation);
  // The coordinates exist only on this stack; nothing stores, logs or transmits them.
  return profileCitySchema.parse(nearestCatalogueCity(coords));
}
export function profileLocationExplanation(value: ProfileLocation): string {
  if (value.source === "manual") return "Your chosen profile city is always used first.";
  if (value.source === "device") return "Using the coarse city saved when you chose Use my location. Refresh or clear it whenever you move.";
  if (value.source === "listings") return `${value.evidenceCount} active listing${value.evidenceCount === 1 ? "" : "s"} you published ${value.confidence === "low" ? "span several cities; this is an uncertain suggestion" : "suggest this city"}.`;
  if (value.source === "rentals") return `${value.evidenceCount} completed rental${value.evidenceCount === 1 ? "" : "s"} ${value.confidence === "low" ? "span several cities; this is an uncertain suggestion" : "suggest this city"}.`;
  return "Choose a profile city, optionally use your location, or let your own listings and completed rentals suggest one.";
}
