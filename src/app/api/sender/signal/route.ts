import { currentSignal } from "@/server/whatsapp/signal";

/** The senders' wake-up signal, prerendered and served from the CDN. It says nothing but "something changed". */
export async function GET(): Promise<Response> {
  return Response.json({ signal: await currentSignal() });
}
