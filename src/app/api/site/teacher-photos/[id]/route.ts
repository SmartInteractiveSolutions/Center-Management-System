import { db } from "@/db/client";
import { logServerError } from "@/server/log";
import { loadSitePhoto } from "@/server/site/queries";

const noStore = { "Cache-Control": "no-store" };

/**
 * A teacher's photo for the public website. No session: only teachers shown on the website (active,
 * switch on, active non-deleted branch) are served; anything else is a plain 404. The short max-age and
 * s-maxage (the CDN honours only the latter) let a photo drop out within minutes after a teacher is hidden.
 */
export async function GET(_request: Request, ctx: RouteContext<"/api/site/teacher-photos/[id]">): Promise<Response> {
  const { id } = await ctx.params;
  try {
    const photo = await loadSitePhoto(db, id);
    if (!photo) return new Response(null, { status: 404, headers: noStore });
    return new Response(new Uint8Array(photo.bytes), {
      headers: {
        "Content-Type": photo.contentType,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "public, max-age=300, s-maxage=300",
        "Content-Disposition": "inline",
      },
    });
  } catch (err) {
    logServerError("site photo", err);
    return new Response(null, { status: 500, headers: noStore });
  }
}
