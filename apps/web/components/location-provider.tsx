"use client";

import React, { createContext, useContext, useState, type ReactNode } from "react";
import { createLocationRequester, requestBrowserLocation, type LocationState } from "../lib/currency-location";

type LocationContextValue = LocationState & { requestLocation: () => Promise<void> };
const LocationContext = createContext<LocationContextValue | null>(null);

export function LocationProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<LocationState>({ coords: null, status: "idle", error: null });
  // Constructing the requester does not call navigator or request permission.
  const [requestLocation] = useState(() => createLocationRequester(setState, () =>
    requestBrowserLocation(typeof navigator === "undefined" ? undefined : navigator.geolocation)));
  return <LocationContext.Provider value={{ ...state, requestLocation }}>{children}</LocationContext.Provider>;
}

export function useLocation(): LocationContextValue {
  const context = useContext(LocationContext);
  if (!context) throw new Error("useLocation must be inside LocationProvider");
  return context;
}
