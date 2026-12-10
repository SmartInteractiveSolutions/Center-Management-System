import { db } from "@/db/client";
import { isCronAuthorized, purgeDeletedBranches } from "@/server/branches/deletion";
import { logServerError } from "@/server/log";
import { purgeTermCleanups } from "@/server/students/term-cleanup";

// Reading the request headers makes this handler dynamic: it is never cached.
// The one purge job: deleted branches, then new-term clean-ups whose 7 days have passed.
export async function GET(request: Request): Promise<Response> {
  if (!isCronAuthorized(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return new Response(null, { status: 404 });
  }
  try {
    const { purged } = await purgeDeletedBranches(db);
    const cleanups = await purgeTermCleanups(db);
    return Response.json(
      { purged: purged.length, termCleanups: cleanups.purged },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    logServerError("purge-branches cron", err);
    return Response.json({ error: "failed" }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
