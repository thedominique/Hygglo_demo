export type Coordinates = { latitude: number; longitude: number };
export type LocationStatus = "idle" | "loading" | "ready" | "error";
export type LocationState = { coords: Coordinates | null; status: LocationStatus; error: string | null };

export function validCoordinates(coords: Coordinates): boolean {
  return Number.isFinite(coords.latitude) && Number.isFinite(coords.longitude)
    && Math.abs(coords.latitude) <= 90 && Math.abs(coords.longitude) <= 180;
}

/** Called only from the explicit user action; no persistence, fetch or reverse-geocoding. */
export function requestBrowserLocation(geolocation: Pick<Geolocation, "getCurrentPosition"> | undefined, timeoutMs = 10_000): Promise<Coordinates> {
  return new Promise((resolve, reject) => {
    if (!geolocation) { reject(new Error("Location is not supported in this browser. You can still choose a currency manually.")); return; }
    const timer = setTimeout(() => reject(new Error("Location timed out. Try again or choose manually.")), timeoutMs + 100);
    try {
      geolocation.getCurrentPosition((position) => {
        clearTimeout(timer);
        const coords = { latitude: position.coords.latitude, longitude: position.coords.longitude };
        if (validCoordinates(coords)) resolve(coords);
        else reject(new Error("Location is unavailable. You can still choose manually."));
      }, (error) => {
        clearTimeout(timer);
        reject(new Error(error.code === 1
          ? "Location permission was denied. You can still choose manually."
          : error.code === 3 ? "Location timed out. Try again or choose manually."
          : "Location is unavailable. You can still choose manually."));
      }, { enableHighAccuracy: false, timeout: timeoutMs, maximumAge: 300_000 });
    } catch {
      clearTimeout(timer);
      reject(new Error("Location is unavailable. You can still choose manually."));
    }
  });
}

/** In-flight clicks from search and currency share one prompt and one ephemeral result. */
export function createLocationRequester(
  update: (state: LocationState) => void,
  locate: () => Promise<Coordinates>,
): () => Promise<void> {
  let pending: Promise<void> | null = null;
  let known: Coordinates | null = null;
  return () => {
    if (pending) return pending;
    if (known) { update({ coords: known, status: "ready", error: null }); return Promise.resolve(); }
    update({ coords: null, status: "loading", error: null });
    pending = Promise.resolve().then(locate).then((coords) => {
      known = coords;
      update({ coords, status: "ready", error: null });
    }, (error: unknown) => {
      update({ coords: null, status: "error", error: error instanceof Error ? error.message : "Location is unavailable." });
    }).finally(() => { pending = null; });
    return pending;
  };
}
