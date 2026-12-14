import { db } from "@/db/client";
import { closeStaleSessions } from "@/server/attendance/sessions";
import { isCronAuthorized } from "@/server/branches/deletion";
import { logServerError } from "@/server/log";

const NO_STORE = { "Cache-Control": "no-store" };

// Reading the request headers makes this handler dynamic: it is never cached.
// The daily auto-close (spec 2026-12-14-attendance-design §5.7): every session left open on
// an earlier Cairo day is closed, the rest of its roster marked absent. Same bearer as the
// purge job; anything else is a 404.
export async function GET(request: Request): Promise<Response> {
  if (!isCronAuthorized(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return new Response(null, { status: 404 });
  }
  try {
    const { closed } = await closeStaleSessions(db);
    return Response.json({ closed }, { status: 200, headers: NO_STORE });
  } catch (err) {
    logServerError("close-sessions cron", err);
    return Response.json({ closed: null, error: "failed" }, { status: 500, headers: NO_STORE });
  }
}
