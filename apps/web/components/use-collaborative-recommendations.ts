"use client";

import { useEffect, useState } from "react";
import { anonymousCollaborative, loadCollaborative, visibleCollaborative } from "../lib/collaborative-recommendations";
import { marketRequest } from "../lib/market-client";
import { useSession } from "./session-provider";

/** Aggregate collaborative scores for the resolved account; never blocks the catalogue. */
export function useCollaborativeRecommendations() {
  const { user, loading } = useSession();
  const userId = !loading ? user?.id ?? null : null;
  const [state, setState] = useState(anonymousCollaborative);
  useEffect(() => {
    if (!userId) { setState(anonymousCollaborative); return; }
    return loadCollaborative(userId, marketRequest, setState);
  }, [userId]);
  return visibleCollaborative(state, userId);
}
