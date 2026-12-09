import { db } from "@/db/client";
import { AppError } from "@/lib/errors";
import { canEnterArea } from "@/lib/roles";
import { logServerError } from "@/server/log";
import { getActor, getCenterScope } from "@/server/session";
import { loadTeacherPhoto } from "@/server/setup/teacher-photos";

const notFound = () => new Response(null, { status: 404, headers: { "Cache-Control": "private, no-store" } });

/**
 * A teacher's photo, for a signed-in admin whose scope covers that teacher. Anyone else, a
 * malformed id or a missing photo is a plain 404 (never confirming the id exists elsewhere).
 */
export async function GET(_request: Request, ctx: RouteContext<"/api/teacher-photos/[id]">): Promise<Response> {
  const { id } = await ctx.params;
  try {
    const actor = await getActor();
    if (!actor || !canEnterArea(actor.role, "admin")) return notFound();
    const scope = await getCenterScope(actor);
    const photo = await loadTeacherPhoto(db, actor, scope, id);
    return new Response(new Uint8Array(photo.bytes), {
      headers: {
        "Content-Type": photo.contentType,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
        "Content-Disposition": "inline",
      },
    });
  } catch (err) {
    if (err instanceof AppError) return notFound();
    logServerError("teacher photo", err);
    return new Response(null, { status: 500, headers: { "Cache-Control": "private, no-store" } });
  }
}
