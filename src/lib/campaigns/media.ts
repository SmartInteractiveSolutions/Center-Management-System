/**
 * A campaign's attachment: what each kind accepts, and where its URL may point. Shared by the
 * builder (browser), the upload route and the campaign service.
 */

export const MEDIA_KINDS = ["image", "video", "file"] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];

/** A campaign takes up to this many attachments, sent in order after (the first with) the message. */
export const MAX_ATTACHMENTS = 5;

/** The list with item `i` moved one place up (-1) or down (+1); unchanged at either end. */
export function moveItem<T>(list: readonly T[], i: number, dir: -1 | 1): T[] {
  const j = i + dir;
  const out = [...list];
  if (i < 0 || i >= list.length || j < 0 || j >= list.length) return out;
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

const MB = 1024 * 1024;

/** Allowed types (null: any type, sent as a file) and the largest size, per kind. */
export const MEDIA_RULES: Record<MediaKind, { types: readonly string[] | null; maxBytes: number }> = {
  image: { types: ["image/jpeg", "image/png", "image/webp"], maxBytes: 5 * MB },
  video: { types: ["video/mp4"], maxBytes: 16 * MB },
  file: { types: null, maxBytes: 50 * MB },
};

/** What the browser's file input accepts for each kind. */
export const MEDIA_ACCEPT: Record<MediaKind, string> = {
  image: "image/jpeg,image/png,image/webp",
  video: "video/mp4",
  file: "",
};

export function isMediaKind(v: unknown): v is MediaKind {
  return typeof v === "string" && (MEDIA_KINDS as readonly string[]).includes(v);
}

const MIMETYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,62}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,62}$/i;

/** A file's type as stored and sent: lower case; an unknown or odd one is a plain binary file. */
export function cleanMimetype(type: string | null | undefined): string {
  const t = (type ?? "").trim().toLowerCase();
  return MIMETYPE.test(t) ? t : "application/octet-stream";
}

/** The kind a file of this type is sent as: a picture, an MP4 video, or anything else as a file. */
export function mediaKindFor(mimetype: string): MediaKind {
  const t = cleanMimetype(mimetype);
  if (MEDIA_RULES.image.types!.includes(t)) return "image";
  if (MEDIA_RULES.video.types!.includes(t)) return "video";
  return "file";
}

/** Null when the file may be attached, else why not. */
export function mediaProblem(file: { type: string; size: number }): "tooBig" | null {
  return file.size > MEDIA_RULES[mediaKindFor(file.type)].maxBytes ? "tooBig" : null;
}

const PUBLIC_BLOB_HOST = /^[a-z0-9][a-z0-9-]*\.public\.blob\.vercel-storage\.com$/;

/**
 * True only for an https URL in a public Vercel Blob store (`*.public.blob.vercel-storage.com`):
 * the sending computer fetches it without a key, so a private store, another host or plain http is refused.
 */
export function isBlobMediaUrl(url: unknown): url is string {
  if (typeof url !== "string" || url.length > 2000) return false;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  return (
    u.protocol === "https:" &&
    u.username === "" &&
    u.password === "" &&
    u.port === "" &&
    PUBLIC_BLOB_HOST.test(u.hostname) &&
    u.pathname.length > 1
  );
}

/** Where the builder uploads attachments (the client-upload token route). */
export const MEDIA_UPLOAD_ROUTE = "/api/campaigns/media";

/** Every upload goes under this folder of the store. */
export const MEDIA_FOLDER = "campaigns/";
