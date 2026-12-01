import { useCallback, useEffect, useRef, useState } from "react";
import { marketRequest } from "./lib/market";

export type Remote<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; data: T };
/** GET path, validate with parse, reload on retry or when deps change. Aborts stale requests. */
export function useRemote<T>(path: string | null, parse: (raw: unknown) => { ok: true; data: T } | { ok: false; message: string }, deps: readonly unknown[] = []) {
  const [state, setState] = useState<Remote<T>>({ status: "loading" });
  const [tick, setTick] = useState(0);
  const parseRef = useRef(parse); parseRef.current = parse;
  const silent = useRef(false);
  useEffect(() => {
    if (path === null) return;
    const controller = new AbortController();
    const wasSilent = silent.current;
    if (!wasSilent) setState({ status: "loading" });
    silent.current = false;
    marketRequest(path, { signal: controller.signal }).then(raw => {
      if (controller.signal.aborted) return;
      const r = parseRef.current(raw);
      setState(r.ok ? { status: "ready", data: r.data } : { status: "error", message: r.message });
    }, (error: unknown) => {
      if (controller.signal.aborted) return;
      // A failed background refresh keeps the last good data instead of blanking the screen.
      setState(prev => wasSilent && prev.status === "ready" ? prev : { status: "error", message: error instanceof Error ? error.message : "The request failed." });
    });
    return () => controller.abort();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, tick, ...deps]);
  const retry = useCallback(() => setTick(t => t + 1), []);
  /** Reload without showing the loading state (for polling). */
  const refresh = useCallback(() => { silent.current = true; setTick(t => t + 1); }, []);
  return { state, retry, refresh };
}
