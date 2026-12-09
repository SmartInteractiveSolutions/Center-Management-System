import type { Metadata } from "next";
import { Suspense } from "react";
import { AdminNotFound } from "@/components/AdminNotFound";
import { ChangePasswordForm } from "@/components/password/ChangePasswordForm";
import { DEFAULT_LOCALE, isLocale } from "@/i18n/config";
import { currentLocale } from "@/i18n/current-locale";
import { getDictionary } from "@/i18n/get-dictionary";
import { guardPage } from "@/server/guard";

export async function generateMetadata({
  params,
}: Pick<PageProps<"/[lang]/admin/account/password">, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.meta.titles.password };
}

/** The signed-in user's own password. Guards itself (see layout). */
export default function ChangePasswordPage() {
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-6 px-4 py-5 md:px-8 md:py-8">
      <Suspense fallback={<div aria-hidden className="min-h-64" />}>
        <ChangePassword />
      </Suspense>
    </div>
  );
}

async function ChangePassword() {
  const guard = await guardPage();
  if (!guard) return <AdminNotFound />;
  const s = (await getDictionary(await currentLocale())).client.password;
  return (
    <section aria-labelledby="password-heading" className="flex flex-col gap-4">
      <div>
        <h1 id="password-heading" className="text-2xl font-black">
          {s.title}
        </h1>
        <p className="text-sm text-muted-foreground">{s.description}</p>
      </div>
      <ChangePasswordForm />
    </section>
  );
}
