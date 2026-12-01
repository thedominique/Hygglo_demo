import { sessionResponseSchema, type DemoUser } from "@demo/contracts";
import { MarketError, marketRequest, type MarketOptions } from "./market";

type SessionSnapshot = { user: DemoUser | null; sessionLoading: boolean; revision: number };
type Request = (path: string, options?: MarketOptions) => Promise<unknown>;
/** Generation checks prevent delayed responses restoring the previous account's data. */
export class SessionStore {
  private snapshot: SessionSnapshot = { user: null, sessionLoading: true, revision: 0 };
  private listeners = new Set<() => void>();
  private generation = 0;
  private authInFlight: Promise<void> | null = null;
  constructor(private readonly request: Request = marketRequest) {}
  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private update(patch: Partial<SessionSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener();
  }
  invalidate = () => this.update({ revision: this.snapshot.revision + 1 });
  suspend = () => { ++this.generation; this.update({ sessionLoading: true }); };
  refreshSession = async (): Promise<void> => {
    // A native login response may be updating the shared cookie jar. Validate after it settles.
    if (this.authInFlight) await this.authInFlight.catch(() => {});
    const generation = ++this.generation;
    this.update({ sessionLoading: true });
    try {
      const result = sessionResponseSchema.parse(await this.request("/auth/session"));
      if (generation === this.generation) this.update({ user: result.user, revision: this.snapshot.revision + 1 });
    } catch (error) {
      if (generation === this.generation) this.update({ user: null, revision: this.snapshot.revision + 1 });
      throw error;
    } finally { if (generation === this.generation) this.update({ sessionLoading: false }); }
  };
  private authenticate(path: string, body?: unknown): Promise<void> {
    if (this.authInFlight) return Promise.reject(new MarketError("session_busy", 409, "An account change is already in progress. Please wait."));
    const generation = ++this.generation;
    this.update({ user: null, sessionLoading: true, revision: this.snapshot.revision + 1 });
    const operation = (async () => {
      try {
        const result = await this.request(path, { method: "POST", ...(body === undefined ? {} : { body }) });
        const user = path === "/auth/logout" ? null : sessionResponseSchema.parse(result).user;
        if (generation === this.generation) this.update({ user, revision: this.snapshot.revision + 1 });
      } finally { if (generation === this.generation) this.update({ sessionLoading: false }); }
    })();
    this.authInFlight = operation;
    void operation.finally(() => { if (this.authInFlight === operation) this.authInFlight = null; }).catch(() => {});
    return operation;
  }
  signIn = (email: string, password: string) => this.authenticate("/auth/login", { email: email.trim(), password });
  signOut = () => this.authenticate("/auth/logout");
}
