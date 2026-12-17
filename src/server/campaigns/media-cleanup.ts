import "server-only";
import { del, list } from "@vercel/blob";
import { and, asc, eq, inArray, like, ne, sql } from "drizzle-orm";
import { campaignAttachments, campaignRecipients, campaigns } from "@/db/schema";
import type { Db } from "@/db/types";
import { MEDIA_FOLDER } from "@/lib/campaigns/media";
import { NO_RESULT } from "@/lib/campaigns/parts";
import { logServerError } from "../log";

/**
 * Frees the Blob store once a campaign's pictures, videos and files aren't needed: the worker
 * calls `purgeFinishedMedia` after each batch, and the daily purge job calls `sweepCampaignMedia`
 * for the rest (cancelled and deleted campaigns, test messages, uploads never saved). A done campaign
 * with failed numbers keeps its files for a week, so a person can send to them again.
 *
 * A deleted file's attachment row stays with an empty `url`, so the campaign page still lists
 * what was sent.
 */

export type MediaStore = {
  remove: (urls: string[]) => Promise<void>;
  list: () => Promise<{ url: string; uploadedAt: Date }[]>;
};

/** An upload no campaign uses is kept this long: its campaign may still be being written. */
const UNUSED_KEEP_MS = 24 * 60 * 60 * 1000;
/** A done campaign with failed numbers keeps its files this long, so it can be sent to them again. */
const RESEND_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
/** A message with no result may still wait at Hypersender, which then needs its files: kept this long. */
const FETCH_MS = 24 * 60 * 60 * 1000;
const DELETE_CHUNK = 100;
const CALL_TIMEOUT_MS = 5_000;

const blobStore: MediaStore = {
  remove: (urls) => del(urls, { abortSignal: AbortSignal.timeout(CALL_TIMEOUT_MS) }),
  list: async () => {
    const out: { url: string; uploadedAt: Date }[] = [];
    let cursor: string | undefined;
    do {
      const page = await list({ prefix: MEDIA_FOLDER, cursor, abortSignal: AbortSignal.timeout(CALL_TIMEOUT_MS) });
      out.push(...page.blobs);
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
    return out;
  },
};

/** The app's store, or null while Storage → Blob isn't turned on. */
const defaultStore = () => (process.env.BLOB_READ_WRITE_TOKEN ? blobStore : null);

const anyRecipient = (statuses: string) => sql`EXISTS (
  SELECT 1 FROM ${campaignRecipients}
  WHERE ${campaignRecipients.campaignId} = ${campaigns.id} AND ${campaignRecipients.status} IN (${sql.raw(statuses)})
)`;

/**
 * Done or cancelled, with every message's result in, or given up a day after it was handed over
 * (WhatsApp has fetched what it needs), and no failed numbers it could still be sent to again.
 */
const overSql = (now: Date) => sql`(
  ${campaigns.status} IN ('done', 'cancelled')
  AND NOT ${anyRecipient("'sending', 'queued'")}
  AND NOT EXISTS (
    SELECT 1 FROM ${campaignRecipients}
    WHERE ${campaignRecipients.campaignId} = ${campaigns.id} AND ${campaignRecipients.status} = 'failed'
      AND ${campaignRecipients.error} LIKE ${`${NO_RESULT}%`}
      AND ${campaignRecipients.queuedAt} > ${new Date(now.getTime() - FETCH_MS).toISOString()}::timestamptz
  )
  AND NOT (
    ${campaigns.status} = 'done'
    AND coalesce(${campaigns.finishedAt} > ${new Date(now.getTime() - RESEND_KEEP_MS).toISOString()}::timestamptz, false)
    AND ${anyRecipient("'failed'")}
  )
)`;

async function removeFiles(store: MediaStore, urls: string[], onRemoved?: (urls: string[]) => Promise<unknown>) {
  for (let i = 0; i < urls.length; i += DELETE_CHUNK) {
    const chunk = urls.slice(i, i + DELETE_CHUNK);
    await store.remove(chunk);
    await onRemoved?.(chunk);
  }
  return urls.length;
}

/**
 * Deletes the files of finished campaigns (of one branch, or all), except one an unfinished
 * campaign also uses. The campaigns stay locked meanwhile, so none is sent again while its files
 * go. Returns how many. Never throws: a failure is logged and tried again by
 * the next run.
 */
export async function purgeFinishedMedia(
  db: Db,
  centerId?: string,
  store: MediaStore | null = defaultStore(),
  now: Date = new Date(),
): Promise<number> {
  if (!store) return 0;
  try {
    const over = overSql(now);
    const stored = like(campaignAttachments.url, `https://%.public.blob.vercel-storage.com/${MEDIA_FOLDER}%`);
    const found = await db
      .selectDistinct({ id: campaigns.id })
      .from(campaignAttachments)
      .innerJoin(campaigns, eq(campaigns.id, campaignAttachments.campaignId))
      .where(and(centerId ? eq(campaignAttachments.centerId, centerId) : undefined, stored, over));
    if (found.length === 0) return 0;
    return await db.transaction(async (tx) => {
      const ids = inArray(campaigns.id, found.map((c) => c.id));
      await tx.select({ id: campaigns.id }).from(campaigns).where(ids).orderBy(asc(campaigns.id)).for("update");
      // Read again now that they are locked: one may have been sent again since.
      const rows = await tx
        .selectDistinct({ url: campaignAttachments.url })
        .from(campaignAttachments)
        .innerJoin(campaigns, eq(campaigns.id, campaignAttachments.campaignId))
        .where(and(ids, stored, over));
      if (rows.length === 0) return 0;
      const inUse = await tx
        .select({ url: campaignAttachments.url })
        .from(campaignAttachments)
        .innerJoin(campaigns, eq(campaigns.id, campaignAttachments.campaignId))
        .where(and(inArray(campaignAttachments.url, rows.map((r) => r.url)), sql`(${over}) IS NOT TRUE`));
      const keep = new Set(inUse.map((r) => r.url));
      let done = 0;
      try {
        await removeFiles(
          store,
          rows.map((r) => r.url).filter((u) => !keep.has(u)),
          async (urls) => {
            await tx.update(campaignAttachments).set({ url: "" }).where(inArray(campaignAttachments.url, urls));
            done += urls.length;
          },
        );
      } catch (err) {
        // What was deleted before it is still recorded; the next run tries the rest.
        logServerError("campaign media cleanup", err);
      }
      return done;
    });
  } catch (err) {
    logServerError("campaign media cleanup", err);
    return 0;
  }
}

/**
 * The daily clean-up: finished campaigns' files in every branch, then whatever is in the
 * campaigns folder for over a day that no campaign uses. Never throws.
 */
export async function sweepCampaignMedia(
  db: Db,
  store: MediaStore | null = defaultStore(),
  now: Date = new Date(),
): Promise<number> {
  if (!store) return 0;
  const finished = await purgeFinishedMedia(db, undefined, store, now);
  try {
    const old = (await store.list()).filter((f) => now.getTime() - f.uploadedAt.getTime() > UNUSED_KEEP_MS);
    if (old.length === 0) return finished;
    const used = await db
      .select({ url: campaignAttachments.url })
      .from(campaignAttachments)
      .where(ne(campaignAttachments.url, ""));
    const keep = new Set(used.map((r) => r.url));
    return finished + (await removeFiles(store, old.map((f) => f.url).filter((u) => !keep.has(u))));
  } catch (err) {
    logServerError("campaign media cleanup", err);
    return finished;
  }
}
