import { after } from "next/server";
import { db } from "@/db/client";
import { purgeFinishedMedia } from "@/server/campaigns/media-cleanup";
import { logServerError } from "@/server/log";
import { senderByKey } from "@/server/whatsapp/senders";
import { syncSender } from "@/server/whatsapp/sync";

const NO_STORE = { "Cache-Control": "no-store" };
const MAX_BODY = 1_000_000;

/** `removed` tells the desktop app its key no longer works: it logs its phones out and forgets them. */
const removed = () => Response.json({ removed: true }, { status: 401, headers: NO_STORE });

/** A sending computer's check-in (see `syncSender`), with its own key. */
export async function POST(request: Request): Promise<Response> {
  try {
    const sender = await senderByKey(db, request.headers.get("authorization"));
    if (!sender) return removed();
    const text = await request.text();
    if (text.length > MAX_BODY) return new Response(null, { status: 413, headers: NO_STORE });
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return new Response(null, { status: 400, headers: NO_STORE });
    }
    const answer = await syncSender(db, sender.id, body);
    if (!answer) return removed();
    if ("stale" in answer) return Response.json(answer, { status: 409, headers: NO_STORE });
    const { changed, ...reply } = answer;
    // A campaign that has just ended no longer needs its files.
    if (changed.length > 0) {
      after(async () => {
        for (const centerId of changed) await purgeFinishedMedia(db, centerId);
      });
    }
    return Response.json(reply, { headers: NO_STORE });
  } catch (err) {
    logServerError("sender sync", err);
    return new Response(null, { status: 500, headers: NO_STORE });
  }
}
