import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { can } from "@/lib/permissions";
import { MEDIA_FOLDER, MEDIA_RULES, isMediaKind } from "@/lib/campaigns/media";
import { canEnterArea } from "@/lib/roles";
import { getActor } from "@/server/session";

/**
 * The campaign builder's attachment upload (Vercel Blob client upload): the browser asks here
 * for a short-lived token, then sends the file straight to the public Blob store, so the file
 * never passes through a server function. Only someone who may create campaigns gets a token;
 * everyone else gets a 404. Without `BLOB_READ_WRITE_TOKEN` it answers 503 `blobNotConfigured`,
 * and the builder says to turn on Storage → Blob (text-only campaigns still work).
 */

const NO_STORE = { "Cache-Control": "private, no-store" };

const json = (body: unknown, status: number) => Response.json(body, { status, headers: NO_STORE });

/** The kind the browser says it is uploading (`{"kind":"image"}`), or null. */
function kindOf(clientPayload: string | null) {
  if (!clientPayload) return null;
  try {
    const parsed: unknown = JSON.parse(clientPayload);
    const kind = typeof parsed === "object" && parsed !== null ? (parsed as { kind?: unknown }).kind : undefined;
    return isMediaKind(kind) ? kind : null;
  } catch {
    return null;
  }
}

export async function POST(request: Request): Promise<Response> {
  const actor = await getActor();
  if (!actor || !canEnterArea(actor.role, "admin") || !can(actor, "campaigns.add")) {
    return new Response(null, { status: 404, headers: NO_STORE });
  }
  if (!process.env.BLOB_READ_WRITE_TOKEN) return json({ error: "blobNotConfigured" }, 503);

  let body: HandleUploadBody;
  try {
    body = (await request.json()) as HandleUploadBody;
  } catch {
    return json({ error: "badRequest" }, 400);
  }
  // Only token requests: there is no upload-completed callback to receive.
  if (typeof body !== "object" || body === null || body.type !== "blob.generate-client-token") {
    return json({ error: "badRequest" }, 400);
  }

  try {
    const result = await handleUpload({
      body,
      request,
      onBeforeGenerateToken: async (pathname, clientPayload) => {
        const kind = kindOf(clientPayload);
        if (!kind || !pathname.startsWith(MEDIA_FOLDER) || pathname.length > 300) throw new Error("refused");
        const rule = MEDIA_RULES[kind];
        return {
          allowedContentTypes: rule.types ? [...rule.types] : undefined,
          maximumSizeInBytes: rule.maxBytes,
          addRandomSuffix: true,
          tokenPayload: null,
        };
      },
    });
    return json(result, 200);
  } catch {
    return json({ error: "refused" }, 400);
  }
}
