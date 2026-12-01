import { handleMarketProxy } from "../../../../lib/market-proxy";
import { revalidateTag } from "next/cache";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ path: string[] }> };
async function handle(request: Request, context: Context): Promise<Response> {
  const { path } = await context.params;
  const response = await handleMarketProxy(request, path, {
    baseUrl: process.env.API_BASE_URL ?? "http://127.0.0.1:4000",
    publicOrigin: process.env.WEB_ORIGIN,
    apiKey: process.env.DEMO_API_KEY,
    trustFlyClientIp: process.env.BANKID_TEST_TRUST_FLY_CLIENT_IP === "true",
    flyAppName: process.env.FLY_APP_NAME,
  });
  const published = request.method === "POST" && path.length === 1 && path[0] === "listings";
  const edited = request.method === "PUT" && path.length === 3 && path[0] === "listings" && path[2] === "edit";
  // Listing removal and account deletion (which removes the owner's listings) both change the public catalogue.
  const removed = request.method === "DELETE" && path.length === 2 && (path[0] === "listings" || (path[0] === "auth" && path[1] === "account"));
  if (response.ok && (published || edited || removed)) revalidateTag("catalogue", { expire: 0 });
  return response;
}
export const GET = handle;
export const HEAD = handle;
export const POST = handle;
export const PUT = handle;
export const DELETE = handle;
