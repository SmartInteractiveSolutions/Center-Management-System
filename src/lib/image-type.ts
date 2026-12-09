export type ImageType = "image/png" | "image/jpeg" | "image/webp";

const has = (b: Uint8Array, at: number, sig: number[]) => sig.every((v, i) => b[at + i] === v);

/** The image type named by the file's first bytes, never by its name or declared type. */
export function sniffImageType(bytes: Uint8Array): ImageType | null {
  if (has(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (has(bytes, 0, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (has(bytes, 0, [0x52, 0x49, 0x46, 0x46]) && has(bytes, 8, [0x57, 0x45, 0x42, 0x50])) return "image/webp";
  return null;
}

/** The largest teacher photo, in bytes (2 MB). Shared by the server check and the form's pre-check. */
export const PHOTO_MAX_BYTES = 2_097_152;

/** The image types a photo input accepts. */
export const PHOTO_TYPES: readonly ImageType[] = ["image/png", "image/jpeg", "image/webp"];

/**
 * A quick check of a picked file from its declared size and type, before it is sent. Large
 * phone photos would otherwise hit the server's request body limit and show the error screen.
 * Advisory only: the server measures and sniffs the bytes itself.
 */
export function precheckPhoto(file: { size: number; type: string }): "photoSize" | "photoType" | null {
  if (file.size > PHOTO_MAX_BYTES) return "photoSize";
  if (!(PHOTO_TYPES as readonly string[]).includes(file.type)) return "photoType";
  return null;
}
