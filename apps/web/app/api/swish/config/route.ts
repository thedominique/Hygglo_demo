import "server-only";
import { handleConfig, proxyDepsFromEnv } from "../../../../lib/swish-proxy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET() {
  return handleConfig(proxyDepsFromEnv());
}
