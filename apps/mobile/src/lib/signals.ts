// Pure web helpers (type-only imports beyond @demo/contracts) shared so native and web record
// demand signals and recommendation impressions under exactly the same rules.
export {
  DemandSignalCapture, createSignalLedger, demandCandidate, parseSignalResponse, reconcileIntent, searchIntentKey, searchSourceFor,
  type DemandCandidate, type SearchIntent, type SearchObservation, type SignalSender,
} from "../../../web/lib/local-demand";
export { createImpressionTracker, impressionsEnabled, type ImpressionTracker, type RankingSource } from "../../../web/lib/recommendation-impressions";
