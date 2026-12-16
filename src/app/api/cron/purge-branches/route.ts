import { db } from "@/db/client";
import { isCronAuthorized, purgeDeletedBranches } from "@/server/branches/deletion";
import { sweepCampaignMedia } from "@/server/campaigns/media-cleanup";
import { kickWorker } from "@/server/campaigns/kick";
import { logServerError } from "@/server/log";
import { purgeTermCleanups } from "@/server/students/term-cleanup";

const NO_STORE = { "Cache-Control": "no-store" };

// Reading the request headers makes this handler dynamic: it is never cached.
// The one purge job: deleted branches and new-term clean-ups whose 7 days have passed. The
// two run independently, so one failing never stops the other; any failure answers 500.
// Afterwards it starts a fresh campaign run for every branch with campaign work (a sweep for
// sending that stopped) and clears campaign files no longer needed; neither fails the job.
export async function GET(request: Request): Promise<Response> {
  if (!isCronAuthorized(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return new Response(null, { status: 404 });
  }
  let ok = true;
  let branches: number | null = null;
  let termCleanups: number | null = null;
  let termCleanupsFailed = 0;
  try {
    branches = (await purgeDeletedBranches(db)).purged.length;
  } catch (err) {
    ok = false;
    logServerError("purge-branches cron", err);
  }
  try {
    const result = await purgeTermCleanups(db);
    termCleanups = result.purged;
    termCleanupsFailed = result.failed;
    if (result.failed > 0) ok = false;
  } catch (err) {
    ok = false;
    logServerError("purge-term-cleanups cron", err);
  }
  try {
    await kickWorker(undefined, "replace");
  } catch (err) {
    logServerError("campaign worker sweep", err);
  }
  await sweepCampaignMedia(db); // logs its own failures
  return Response.json(
    { purged: branches, termCleanups, termCleanupsFailed, ...(ok ? {} : { error: "failed" }) },
    { status: ok ? 200 : 500, headers: NO_STORE },
  );
}
