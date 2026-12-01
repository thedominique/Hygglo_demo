import { recommendationsResponseSchema } from "@demo/contracts";

// Client side of GET /api/market/recommendations: user-based collaborative
// filtering computed on the server. The client only ever sees aggregate
// per-listing scores, never other users' identities, histories or counts.

export type CollaborativeSource = "collaborative" | "none";
export type CollaborativeScores = { source: CollaborativeSource; scores: ReadonlyMap<string, number> };
export type CollaborativeState = { userId: string | null; status: "anonymous" | "loading" | "ready" | "error"; data: CollaborativeScores | null };
export const anonymousCollaborative: CollaborativeState = { userId: null, status: "anonymous", data: null };
type Request = (path: string, options: RequestInit) => Promise<unknown>;

/** Shared contract check; anything unexpected is a failure, never partially trusted. */
export function parseRecommendations(value: unknown): CollaborativeScores {
  const parsed = recommendationsResponseSchema.parse(value);
  return { source: parsed.source, scores: new Map(parsed.items.map((item) => [item.listingId, item.score])) };
}

/** Collaborative signal is usable only when the server says so and returned at least one score. */
export function hasCollaborativeSignal(data: CollaborativeScores | null | undefined): data is CollaborativeScores {
  return Boolean(data && data.source === "collaborative" && data.scores.size > 0);
}

/** Render-time identity gate: another account's (or a pending identity's) scores are never visible. */
export function visibleCollaborative(state: CollaborativeState, userId: string | null): CollaborativeState {
  if (!userId) return anonymousCollaborative;
  return state.userId === userId ? state : { userId, status: "loading", data: null };
}

/**
 * One cancellable private no-store request. With keepPrevious (a refresh) the last
 * scores for the same account stay until the new ones land.
 */
export function loadCollaborative(userId: string, request: Request, publish: (update: (state: CollaborativeState) => CollaborativeState) => void, keepPrevious = false): () => void {
  const controller = new AbortController();
  publish((state) => keepPrevious && state.userId === userId && state.status === "ready" ? state : { userId, status: "loading", data: null });
  void request("/recommendations", { signal: controller.signal, cache: "no-store" }).then((result) => {
    if (controller.signal.aborted) return;
    const data = parseRecommendations(result);
    publish(() => ({ userId, status: "ready", data }));
  }).catch(() => {
    if (!controller.signal.aborted) publish(() => ({ userId, status: "error", data: null }));
  });
  return () => controller.abort();
}
