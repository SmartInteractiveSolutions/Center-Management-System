import "server-only";
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

/**
 * Seals small secrets (a branch's Hypersender token) for storage: AES-256-GCM with a random
 * 12-byte IV, under a key derived with HKDF-SHA256 from `BETTER_AUTH_SECRET`, so no new
 * environment variable is needed. Output: `v1.<iv>.<tag>.<cipher>`, each part base64url.
 * Errors never carry the secret or the sealed text.
 */

const VERSION = "v1";
const IV_BYTES = 12;
const TAG_BYTES = 16;

function key(): Buffer {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error("secret-box: BETTER_AUTH_SECRET is not set");
  return Buffer.from(hkdfSync("sha256", secret, "saqr-secret-box", VERSION, 32));
}

export function sealSecret(plain: string): string {
  const k = key();
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", k, iv);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString("base64url"), tag.toString("base64url"), body.toString("base64url")].join(".");
}

/** The plain text of `sealSecret`'s output; throws when it was tampered with or sealed under another key. */
export function openSecret(sealed: string): string {
  const k = key();
  const parts = sealed.split(".");
  if (parts.length !== 4 || parts[0] !== VERSION) throw new Error("secret-box: malformed sealed value");
  const iv = Buffer.from(parts[1], "base64url");
  const tag = Buffer.from(parts[2], "base64url");
  const body = Buffer.from(parts[3], "base64url");
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) throw new Error("secret-box: malformed sealed value");
  try {
    const decipher = createDecipheriv("aes-256-gcm", k, iv, { authTagLength: TAG_BYTES });
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
  } catch {
    throw new Error("secret-box: the sealed value failed authentication");
  }
}
