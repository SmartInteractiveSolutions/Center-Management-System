import { asc, eq } from "drizzle-orm";
import { campaignAttachments } from "@/db/schema";
import type { Executor } from "@/db/types";
import type { MediaKind } from "@/lib/campaigns/media";

/** `url` is empty once the file is deleted from storage (see media-cleanup). */
export type CampaignMedia = { url: string; kind: MediaKind; mimetype: string; fileName: string };

/** A campaign's attachments in sending order. */
export async function attachmentsOf(db: Executor, campaignId: string): Promise<CampaignMedia[]> {
  return db
    .select({
      url: campaignAttachments.url,
      kind: campaignAttachments.kind,
      mimetype: campaignAttachments.mimetype,
      fileName: campaignAttachments.fileName,
    })
    .from(campaignAttachments)
    .where(eq(campaignAttachments.campaignId, campaignId))
    .orderBy(asc(campaignAttachments.position));
}
