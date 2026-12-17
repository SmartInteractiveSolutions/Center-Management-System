import "server-only";
import { getHookByToken, getRun, resumeHook, start } from "workflow/api";
import { HookConflictError, HookNotFoundError } from "workflow/errors";
import { db as appDb } from "@/db/client";
import type { Db } from "@/db/types";
import { isUuid } from "@/lib/uuid";
import { sendCampaigns, senderToken } from "@/workflows/send-campaigns";
import { logServerError } from "../log";
import { branchesWithWork, settleWithoutSender } from "./worker";

/**
 * What to do when the branch already has a run:
 * - `start` (a campaign was started or resumed): wake it, so it doesn't sit out a long pause, or
 *   replace it when it belongs to another version of the app;
 * - `nudge` (the open page, every 10 s): nothing; it only looks, which records no event;
 * - `replace` (the nightly job): end it and start a fresh one. A run stays on the deployment it
 *   started on, so this is also what frees a branch whose run was left on a deleted one.
 */
export type KickMode = "start" | "nudge" | "replace";

const MAX_TRIES = 3;

/**
 * Whether the branch has a run that got going. One still `pending` may have lost its first
 * message; a refused `start` sends that again, so it is left to `start`.
 */
async function hasRun(token: string): Promise<boolean> {
  try {
    const { runId } = await getHookByToken(token);
    return (await getRun(runId).status) !== "pending";
  } catch (err) {
    if (HookNotFoundError.is(err)) return false;
    throw err;
  }
}

/**
 * Whether the branch's run belongs to another version of the app than the live site's own. Only
 * the live site answers yes (a preview or an old deployment's address never replaces the run),
 * and only when it can tell: otherwise the run is just woken.
 */
async function isOtherVersion(token: string): Promise<boolean> {
  const current = process.env.VERCEL_DEPLOYMENT_ID;
  if (!current || process.env.VERCEL_ENV !== "production") return false;
  try {
    const of = (await getHookByToken(token)).resumeContext?.deploymentId;
    return of !== undefined && of !== current;
  } catch {
    return false;
  }
}

async function kickBranch(centerId: string, mode: KickMode): Promise<void> {
  const token = senderToken(centerId);
  if (mode === "nudge" && (await hasRun(token))) return;
  for (let i = 0; i < MAX_TRIES; i++) {
    let owner: string | undefined;
    try {
      await start(sendCampaigns, [centerId], { hook: { token } });
      return;
    } catch (err) {
      if (!HookConflictError.is(err)) throw err;
      owner = err.conflictingRunId;
    }
    if (mode === "nudge") return;
    // Never on a nudge: pages left open on two versions would keep replacing each other's run.
    if (mode === "replace" || (await isOtherVersion(token))) {
      try {
        if (owner) await getRun(owner).cancel({ cancelReason: "replaced by a fresh run" });
      } catch {
        // It ended by itself meanwhile; if not, the next start is refused again.
      }
      continue;
    }
    try {
      await resumeHook(token, {});
      return;
    } catch (err) {
      if (!HookNotFoundError.is(err)) throw err; // else: it just ended, start again
    }
  }
  throw new Error(`no run could be started or woken in ${MAX_TRIES} tries`);
}

/**
 * Makes sure a branch's campaigns are being sent, or every branch's with work when `centerId`
 * is left out. Cheap when there is nothing to do: one query. A branch with work but no WhatsApp
 * connection gets no run: its sending campaigns are paused and its stale numbers given up right
 * here. Never throws; failures are logged.
 */
export async function kickWorker(
  centerId: string | undefined,
  mode: KickMode,
  deps: { db?: Db } = {},
): Promise<void> {
  try {
    if (centerId !== undefined && !isUuid(centerId)) return;
    // A developer's computer may be on the live database: looking at a page there must not send.
    if (mode === "nudge" && process.env.NODE_ENV === "development") return;
    const db = deps.db ?? appDb;
    for (const b of await branchesWithWork(db, centerId)) {
      try {
        if (b.connected) await kickBranch(b.centerId, mode);
        else await settleWithoutSender(db, b.centerId, new Date());
      } catch (err) {
        logServerError("campaign worker kick", err);
      }
    }
  } catch (err) {
    logServerError("campaign worker kick", err);
  }
}
