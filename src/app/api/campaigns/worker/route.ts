import { after } from "next/server";
import { db } from "@/db/client";
import { isUuid } from "@/lib/uuid";
import { isCronAuthorized } from "@/server/branches/deletion";
import { kickWorker, runWorkerBatch } from "@/server/campaigns/worker";
import { logServerError } from "@/server/log";

/**
 * The campaign worker: one paced batch for a branch (`{ centerId }`), behind the cron secret.
 * While work remains, and this run held the branch's lease, it wakes itself again after the
 * response and a short pause, so sending carries on with the page closed. A run that found
 * the branch busy stops there: the run holding the lease carries on.
 */

export const maxDuration = 60;

/** The pause before the next batch, inside `after`. */
const NEXT_BATCH_PAUSE_MS = 5_000;

const NO_STORE = { "Cache-Control": "no-store" };

export async function POST(request: Request): Promise<Response> {
  if (!isCronAuthorized(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return new Response(null, { status: 401, headers: NO_STORE });
  }
  let centerId: unknown;
  try {
    centerId = ((await request.json()) as { centerId?: unknown } | null)?.centerId;
  } catch {
    centerId = undefined;
  }
  if (!isUuid(centerId)) return Response.json({ error: "invalid" }, { status: 400, headers: NO_STORE });

  try {
    const { sent, more, leased } = await runWorkerBatch(db, centerId);
    if (more && leased) {
      after(async () => {
        await new Promise((resolve) => setTimeout(resolve, NEXT_BATCH_PAUSE_MS));
        await kickWorker(centerId);
      });
    }
    return Response.json({ sent, more }, { headers: NO_STORE });
  } catch (err) {
    logServerError("campaign worker", err);
    return Response.json({ error: "failed" }, { status: 500, headers: NO_STORE });
  }
}
