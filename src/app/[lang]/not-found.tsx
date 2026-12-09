import { NotFoundView } from "@/components/NotFoundView";
import { currentLocale } from "@/i18n/current-locale";
import { getDictionary } from "@/i18n/get-dictionary";

/**
 * Shown for a `notFound()` thrown below `[lang]` (for example an unknown admin section).
 * Unknown paths render the same view directly from `[...rest]`.
 */
export default async function NotFound() {
  const locale = await currentLocale();
  const dict = await getDictionary(locale);
  return <NotFoundView locale={locale} t={dict.notFound} />;
}
