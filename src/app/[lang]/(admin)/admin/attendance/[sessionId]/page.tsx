import type { Metadata } from "next";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { AdminNotFound } from "@/components/AdminNotFound";
import { TakeScreen } from "@/components/attendance/TakeScreen";
import { db } from "@/db/client";
import { DEFAULT_LOCALE, isLocale, localizePath } from "@/i18n/config";
import { currentLocale } from "@/i18n/current-locale";
import { getDictionary } from "@/i18n/get-dictionary";
import { cairoDate } from "@/lib/cairo-today";
import { can, canAny } from "@/lib/permissions";
import { getRegister } from "@/server/attendance/board";
import { guardPage, loadOrNull, parseId } from "@/server/guard";

type Props = PageProps<"/[lang]/admin/attendance/[sessionId]">;

export async function generateMetadata({ params }: Pick<Props, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.meta.titles.attendance };
}

/** One session's take screen (or its read-only register). The id is read under Suspense (see layout). */
export default function TakePage({ params }: Pick<Props, "params">) {
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-5 md:px-8 md:py-8">
      <Suspense fallback={<div aria-hidden className="min-h-64" />}>
        <Take params={params} />
      </Suspense>
    </div>
  );
}

async function Take({ params }: Pick<Props, "params">) {
  const guard = await guardPage((a) => canAny(a, ["attendance.add", "attendance.view"]));
  if (!guard) return <AdminNotFound />;
  const { actor, scope } = guard;
  const { sessionId } = await params;
  // "All branches" can read a register; another branch's session id is not found.
  const register = await loadOrNull(() => getRegister(db, actor, scope, parseId(sessionId)));
  if (!register) return <AdminNotFound />;
  const locale = await currentLocale();
  const t = (await getDictionary(locale)).client.attendance;
  // Writes need one branch: in "All branches" the register is read-only and asks for one.
  const one = scope.kind === "one";

  return (
    <>
      <Link
        href={localizePath(locale, "/admin/attendance")}
        className="inline-flex w-fit items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft aria-hidden className="size-4 rtl:rotate-180" />
        {t.back}
      </Link>
      <TakeScreen
        key={register.session.id}
        register={register}
        today={cairoDate(new Date())}
        rights={{ add: one && can(actor, "attendance.add"), edit: one && can(actor, "attendance.edit") }}
        chooseBranch={!one && canAny(actor, ["attendance.add", "attendance.edit"])}
        canCollect={one && can(actor, "payments.add")}
      />
    </>
  );
}
