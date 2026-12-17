import type { Metadata } from "next";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { AdminNotFound } from "@/components/AdminNotFound";
import { RequirementStudents } from "@/components/payments/RequirementStudents";
import { db } from "@/db/client";
import { DEFAULT_LOCALE, isLocale, localizePath } from "@/i18n/config";
import { currentLocale } from "@/i18n/current-locale";
import { getDictionary } from "@/i18n/get-dictionary";
import { cairoDate } from "@/lib/cairo-today";
import { can } from "@/lib/permissions";
import { guardPage, loadOrNull } from "@/server/guard";
import { getRequirement, requirementOptions } from "@/server/payments/requirements";

type Props = PageProps<"/[lang]/admin/payments/requirements/[id]">;

export async function generateMetadata({ params }: Pick<Props, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.meta.titles.requirements };
}

/** One of «متطلبات الدفع» with its students (spec 2026-12-14-payments-design §5.8). */
export default function RequirementPage({ params }: Pick<Props, "params">) {
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-5 md:px-8 md:py-8">
      <Suspense fallback={<div aria-hidden className="min-h-64" />}>
        <Requirement params={params} />
      </Suspense>
    </div>
  );
}

async function Requirement({ params }: Pick<Props, "params">) {
  const guard = await guardPage("payments.view");
  if (!guard) return <AdminNotFound />;
  const { actor, scope } = guard;
  const { id } = await params;
  const detail = await loadOrNull(() => getRequirement(db, actor, scope, id));
  if (!detail) return <AdminNotFound />;
  const locale = await currentLocale();
  const t = (await getDictionary(locale)).client.payments.requirements;
  // Written in one branch only: "All branches" shows it and asks for one.
  const one = scope.kind === "one";
  const canEdit = can(actor, "payments.edit");
  const options = one && canEdit ? await requirementOptions(db, actor, scope) : null;

  return (
    <>
      <Link
        href={localizePath(locale, "/admin/payments/requirements")}
        className="inline-flex w-fit items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft aria-hidden className="size-4 rtl:rotate-180" />
        {t.back}
      </Link>
      <RequirementStudents
        key={detail.requirement.id}
        detail={detail}
        options={options}
        today={cairoDate(new Date())}
        canSeeStudents={can(actor, "students.view")}
        showBranch={!one}
        chooseBranch={!one && canEdit}
      />
    </>
  );
}
