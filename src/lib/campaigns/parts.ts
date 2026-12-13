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
