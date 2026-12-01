import "server-only";
import { handleCreate, proxyDepsFromEnv } from "../../../../lib/swish-proxy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function POST(request: Request) {
  return handleCreate(request, proxyDepsFromEnv());
}
