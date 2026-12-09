"use server";

import { revalidatePath } from "next/cache";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { db } from "@/db/client";
import { DEFAULT_LOCALE, LOCALE_COOKIE, isLocale, localizePath } from "@/i18n/config";
import { isAllCentersRole } from "@/lib/roles";
import { auth } from "@/server/auth";
import { CENTER_SCOPE_COOKIE, resolveCenterScope } from "@/server/scope";
import { getActor } from "@/server/session";

const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;

/**
 * Ends the session, forgets the branch choice and returns to the login page in the
 * saved language (the cookie; root params are not available in Server Actions).
 */
export async function logout(): Promise<void> {
  await auth.api.signOut({ headers: await headers() });
  const cookieStore = await cookies();
  cookieStore.delete(CENTER_SCOPE_COOKIE);
  const saved = cookieStore.get(LOCALE_COOKIE)?.value;
  redirect(localizePath(isLocale(saved) ? saved : DEFAULT_LOCALE, "/login"));
}

/**
 * Stores the developer's or owner's branch choice. Does nothing for anyone else. The value is
 * validated and stored canonically: a known active center id, otherwise "all".
 */
export async function setCenterScope(value: string): Promise<void> {
  const actor = await getActor();
  if (!actor || !isAllCentersRole(actor.role)) return;

  const scope = await resolveCenterScope(db, actor, typeof value === "string" ? value : null);
  (await cookies()).set(CENTER_SCOPE_COOKIE, scope.kind === "all" ? "all" : scope.centerId, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: ONE_YEAR_SECONDS,
  });
  // Route-file form: implicit tags are derived from the file path, e.g.
  // "/[lang]/(admin)/admin/layout", so this covers the admin area in both languages.
  revalidatePath("/[lang]/(admin)/admin", "layout");
}
