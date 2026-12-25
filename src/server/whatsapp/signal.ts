import "server-only";
import { cacheLife, cacheTag, revalidateTag } from "next/cache";

/**
 * The wake-up signal of the computers that send: a value that changes when there is something new
 * for them. They look at it often, so it is served from the CDN's cache and costs neither a
 * function call nor a database query; only when it changed do they check in (`syncSender`).
 */

const SIGNAL_TAG = "whatsapp-signal";

export async function currentSignal(): Promise<string> {
  "use cache";
  cacheLife("max");
  cacheTag(SIGNAL_TAG);
  return crypto.randomUUID();
}

/** Tells the computers to check in: call it after a change they should act on. */
export function wakeSenders(): void {
  // Not 0: that would also refresh the page the change was made on, which its action does itself.
  revalidateTag(SIGNAL_TAG, { expire: 1 });
}
