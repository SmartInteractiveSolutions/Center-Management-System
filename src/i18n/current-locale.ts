import "server-only";
import { notFound } from "next/navigation";
import { lang } from "next/root-params";
import { isLocale, type Locale } from "./config";

/**
 * The locale of the page being rendered, from the `[lang]` root segment. For Server
 * Components and the server utilities they call only: root params are unavailable in
 * Server Actions and Route Handlers (read the locale cookie there instead).
 */
export async function currentLocale(): Promise<Locale> {
  const value = await lang();
  if (!isLocale(value)) notFound();
  return value;
}
