import "server-only";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { db } from "@/db/client";
import { localizePath } from "@/i18n/config";
import { currentLocale } from "@/i18n/current-locale";
import { canEnterArea, homePathFor, type Area } from "@/lib/roles";
import { loadActor, type Actor } from "./actor";
import { auth } from "./auth";
import { CENTER_SCOPE_COOKIE, resolveCenterScope, type CenterScope } from "./scope";

/**
 * Request-bound wrappers around the pure actor/scope layer. Not unit tested;
 * covered end to end.
 */

/**
 * The signed-in actor for this request, or null. Runs once per request. Free of root
 * params, so Server Actions may call it.
 */
export const getActor = cache(async (): Promise<Actor | null> => {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return null;
  return loadActor(db, session.user.id);
});

/**
 * Returns the actor if they may enter `area`; otherwise redirects (login or their home)
 * in the page's language. Reads the `[lang]` root param, so call it only from pages,
 * layouts and Server Components, never from a Server Action (use `getActor` there).
 */
export async function requireArea(area: Area): Promise<Actor> {
  const actor = await getActor();
  const locale = await currentLocale();
  if (!actor) redirect(localizePath(locale, "/login"));
  if (!canEnterArea(actor.role, area)) redirect(localizePath(locale, homePathFor(actor.role)));
  return actor;
}

/** The actor's center scope, using the developer's or owner's cookie choice (validated against `centers`). */
export const getCenterScope = cache(async (actor: Actor): Promise<CenterScope> => {
  const cookieStore = await cookies();
  return resolveCenterScope(db, actor, cookieStore.get(CENTER_SCOPE_COOKIE)?.value);
});
