"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { db } from "@/db/client";
import { DEFAULT_LOCALE, LOCALE_COOKIE, isLocale, switchLocalePath } from "@/i18n/config";
import { setUserLocale } from "@/server/locale";
import { LOCALE_COOKIE_OPTIONS } from "@/server/locale-cookie";
import { getActor } from "@/server/session";

/** Language switch: saves the choice (account + cookie) and returns to the same page in it. */
export async function setLocale(form: FormData): Promise<void> {
  const rawLocale = form.get("locale");
  const rawPath = form.get("path");
  const path = typeof rawPath === "string" ? rawPath : "";

  if (!isLocale(rawLocale)) redirect(switchLocalePath(path, DEFAULT_LOCALE));

  const actor = await getActor();
  if (actor) await setUserLocale(db, actor.userId, rawLocale);

  (await cookies()).set(LOCALE_COOKIE, rawLocale, LOCALE_COOKIE_OPTIONS);
  redirect(switchLocalePath(path, rawLocale));
}
