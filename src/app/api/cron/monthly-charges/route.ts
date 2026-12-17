import { db } from "@/db/client";
import { isCronAuthorized } from "@/server/branches/deletion";
import { logServerError } from "@/server/log";
import { runMonthlyCharges } from "@/server/payments/monthly";

/** Seconds. The job commits as it goes: stopped here, it keeps what it did and the next night continues. */
export const maxDuration = 300;

const NO_STORE = { "Cache-Control": "no-store" };

// Reading the request headers makes this handler dynamic: it is never cached.
// The daily monthly fees (spec 2026-12-14-payments-design §5.4): every branch's enrolments
// get the current Cairo month's fee, paid from credit at once. Same bearer as the purge job;
// anything else is a 404.
export async function GET(request: Request): Promise<Response> {
  if (!isCronAuthorized(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return new Response(null, { status: 404 });
  }
  try {
    const { created } = await runMonthlyCharges(db);
    return Response.json({ created }, { status: 200, headers: NO_STORE });
  } catch (err) {
    logServerError("monthly-charges cron", err);
    return Response.json({ created: null, error: "failed" }, { status: 500, headers: NO_STORE });
  }
}
