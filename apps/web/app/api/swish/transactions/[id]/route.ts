import "server-only";
import { handleGet, proxyDepsFromEnv } from "../../../../../lib/swish-proxy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return handleGet(id, proxyDepsFromEnv());
}
