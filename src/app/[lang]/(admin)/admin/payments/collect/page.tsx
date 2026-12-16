import type { Metadata } from "next";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { AdminNotFound } from "@/components/AdminNotFound";
import { CollectScreen } from "@/components/payments/CollectScreen";
import { db } from "@/db/client";
import { DEFAULT_LOCALE, isLocale, localizePath } from "@/i18n/config";
import { currentLocale } from "@/i18n/current-locale";
import { getDictionary } from "@/i18n/get-dictionary";
import { can } from "@/lib/permissions";
import { guardPage, loadOrNull } from "@/server/guard";
import { collectContext } from "@/server/payments/collect";
import { isUuid } from "@/server/scope";

type Props = PageProps<"/[lang]/admin/payments/collect">;

export async function generateMetadata({ params }: Pick<Props, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.meta.titles.collectPayment };
}

/**
 * «تحصيل الدفع» (spec 2026-12-14-payments-design §5.5). `?student=<id>` opens a student;
 * `?from=attendance&session=<id>` adds the way back to that session's take screen.
 */
export default function CollectPage({ searchParams }: Pick<Props, "searchParams">) {
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-5 md:px-8 md:py-8">
      <Suspense fallback={<div aria-hidden className="min-h-64" />}>
        <Collect searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Collect({ searchParams }: Pick<Props, "searchParams">) {
  const guard = await guardPage("payments.add");
  if (!guard) return <AdminNotFound />;
  const { actor, scope } = guard;
  const locale = await currentLocale();
  const t = (await getDictionary(locale)).client.payments.collect;
  const { student, from, session } = await searchParams;

  const heading = (
    <>
      {from === "attendance" && isUuid(session) && (
        <Link
          href={localizePath(locale, `/admin/attendance/${session}`)}
          className="inline-flex w-fit items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft aria-hidden className="size-4 rtl:rotate-180" />
          {t.backToAttendance}
        </Link>
      )}
      <div>
        <h1 className="text-2xl font-black">{t.title}</h1>
        <p className="text-sm text-muted-foreground">{t.intro}</p>
      </div>
    </>
  );

  // Money goes to one branch: "All branches" asks for one first, as attendance does.
  if (scope.kind === "all") {
    return (
      <>
        {heading}
        <p className="rounded-xl bg-muted p-4 text-sm text-muted-foreground">{t.chooseBranch}</p>
      </>
    );
  }

  const initial = isUuid(student) ? await loadOrNull(() => collectContext(db, actor, scope, student)) : null;
  return (
    <>
      {heading}
      {student !== undefined && !initial && (
        <p role="alert" className="rounded-xl bg-destructive/10 p-4 text-sm font-medium text-destructive">
          {t.notFound}
        </p>
      )}
      <CollectScreen
        // Another student or another branch starts the screen afresh.
        key={`${scope.centerId}:${initial?.student.id ?? ""}`}
        initial={initial}
        canSearch={can(actor, "students.view")}
        canPrint={can(actor, "payments.view")}
      />
    </>
  );
}
