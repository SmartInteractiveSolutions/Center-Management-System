import { db } from "@/db/client";
import { isCronAuthorized, purgeDeletedBranches } from "@/server/branches/deletion";
import { logServerError } from "@/server/log";

// Reading the request headers makes this handler dynamic: it is never cached.
export async function GET(request: Request): Promise<Response> {
  if (!isCronAuthorized(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return new Response(null, { status: 404 });
  }
  try {
    const { purged } = await purgeDeletedBranches(db);
    return Response.json({ purged: purged.length }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    logServerError("purge-branches cron", err);
    return Response.json({ error: "failed" }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
