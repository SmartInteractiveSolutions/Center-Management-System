import type { Metadata } from "next";
import { Suspense } from "react";
import { AreaPlaceholder } from "@/components/AreaPlaceholder";
import { DEFAULT_LOCALE, isLocale } from "@/i18n/config";
import { currentLocale } from "@/i18n/current-locale";
import { getDictionary } from "@/i18n/get-dictionary";
import { requireArea } from "@/server/session";

export async function generateMetadata({
  params,
}: Pick<PageProps<"/[lang]/student">, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.meta.titles.placeholder };
}

export default function StudentPage() {
  return (
    <Suspense fallback={<main className="flex-1" aria-hidden />}>
      <Welcome />
    </Suspense>
  );
}

/** Placeholder until the student dashboard is built; guards the area. */
async function Welcome() {
  const actor = await requireArea("student");
  const locale = await currentLocale();
  const dict = await getDictionary(locale);
  return <AreaPlaceholder dict={dict} locale={locale} name={actor.name} />;
}
