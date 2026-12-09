import { localizePath } from "@/i18n/config";
import { currentLocale } from "@/i18n/current-locale";
import { getDictionary } from "@/i18n/get-dictionary";
import { NotFoundCard } from "./NotFoundCard";

/**
 * What an admin page renders in place when access is missing or the record is out of
 * scope, malformed or gone. It sits inside the shell's `<main>`, so the shell stays.
 * Admin pages never call `notFound()`. Its button goes back to the dashboard, not to the
 * public website.
 */
export async function AdminNotFound() {
  const locale = await currentLocale();
  const dict = await getDictionary(locale);
  return (
    <div className="flex flex-1 items-center justify-center px-4 py-12">
      <NotFoundCard homeHref={localizePath(locale, "/admin")} t={dict.notFound} />
    </div>
  );
}
