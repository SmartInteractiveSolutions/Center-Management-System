import type { MediaKind } from "./media";

export type PartMedia = { url: string; mimetype: string; fileName: string };

/** One WhatsApp message of a campaign's send to one number. */
export type CampaignPart = { kind: "text"; text: string } | { kind: MediaKind; media: PartMedia; caption?: string };

/**
 * What one number gets, in order: the text alone without attachments; otherwise the first
 * attachment with the text as its caption (whatever its kind: a single attachment has always
 * gone this way, files included), then the other attachments without a caption.
 */
export function campaignParts(
  text: string,
  attachments: readonly { kind: MediaKind; url: string; mimetype: string; fileName: string }[],
): CampaignPart[] {
  if (attachments.length === 0) return [{ kind: "text", text }];
  return attachments.map((a, i) => {
    const media = { url: a.url, mimetype: a.mimetype, fileName: a.fileName };
    return i === 0 ? { kind: a.kind, media, caption: text } : { kind: a.kind, media };
  });
}

/** How far a number's messages got: «after 2 of 3 messages». One wording for every cut-short send. */
export const afterParts = (sent: number, total: number) => `after ${sent} of ${total} messages`;

/** A refused part: WhatsApp's reason, and how far the number got when it has several messages. */
export const refusedError = (error: string, sent: number, total: number) =>
  total > 1 ? `${error} — stopped ${afterParts(sent, total)}` : error;

/** A campaign cancelled while a number was mid-way through its messages. */
export const cancelledError = (sent: number, total: number) => `cancelled ${afterParts(sent, total)}`;

const INTERRUPTED = "sending was interrupted";

/** A send that died mid-way (its claim went stale): never resent by itself, a person checks it. */
export const interruptedError = (sent: number, total: number) =>
  `${INTERRUPTED}${total > 1 ? ` ${afterParts(sent, total)}` : ""} — check this number by hand`;

/** The number has no WhatsApp account. */
export const NOT_ON_WHATSAPP = "this number isn't on WhatsApp";

/** An attachment could not be read from storage. */
export const MISSING_FILE = "an attached file could not be read";

/** Messages sent through the service used before the centre's own phones, which never said what became of them. */
export const NO_RESULT = "no result from WhatsApp";

/** How long such a message may still go out. Till then its files are kept and it can't be sent again. */
export const MAY_STILL_SEND_MS = 24 * 60 * 60 * 1000;

const UNSURE = "no clear answer from WhatsApp";

/** A message whose answer was lost: it may have arrived, so it is never resent by itself; a person checks it. */
export const unsureError = (error: string, sent: number, total: number) =>
  `${UNSURE} (${error})${total > 1 ? ` ${afterParts(sent, total)}` : ""} — it may have arrived, check this number by hand`;

/** Whether a number failed because its answer was lost. */
export const isUnsureError = (error: string | null) => error?.startsWith(UNSURE) ?? false;

/**
 * How the errors start that leave it open whether the message arrived (the last: taken by WhatsApp,
 * before such replies were kept as `UNSURE`).
 */
export const UNCLEAR_STARTS = [NO_RESULT, UNSURE, INTERRUPTED, "no queued request id"] as const;

/** How many messages a number gets: one per attachment, or the text alone. */
export const partCount = (attachments: number) => Math.max(1, attachments);
