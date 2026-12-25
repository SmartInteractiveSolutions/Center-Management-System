import { and, eq } from "drizzle-orm";
import { campaigns, type CampaignPauseReason } from "@/db/schema";
import type { Executor } from "@/db/types";
import { recordActivity } from "../activity";
import type { Actor } from "../actor";

/**
 * Pauses the branch's sending campaigns (or just `campaignId`, if it is still sending) and
 * records why: the campaign page shows the reason until it resumes. Their numbers stay as they
 * are (pending or queued). One `campaign.autoPause` row per campaign, by `actor` (null: the
 * phone sync). Run it inside the caller's transaction, or wrap it in one.
 *
 * No server-only import, like the branch deletion that calls it.
 */
export async function pauseSendingCampaigns(
  ex: Executor,
  centerId: string,
  reason: CampaignPauseReason,
  opts: { actor?: Actor | null; campaignId?: string } = {},
): Promise<void> {
  const paused = await ex
    .update(campaigns)
    .set({ status: "paused", pausedReason: reason })
    .where(
      and(
        eq(campaigns.centerId, centerId),
        eq(campaigns.status, "sending"),
        opts.campaignId ? eq(campaigns.id, opts.campaignId) : undefined,
      ),
    )
    .returning({ id: campaigns.id });
  for (const c of paused) {
    await recordActivity(ex, {
      actor: opts.actor ?? null,
      centerId,
      action: "campaign.autoPause",
      entity: "campaign",
      entityId: c.id,
      details: { reason },
    });
  }
}
