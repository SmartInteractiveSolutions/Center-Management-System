import { unstable_rethrow } from "next/navigation";
import { db } from "@/db/client";
import { getDictionary } from "@/i18n/get-dictionary";
import { AppError } from "@/lib/errors";
import { canEnterArea } from "@/lib/roles";
import { logServerError } from "@/server/log";
import { reportOptions } from "@/server/reports/reads";
import { loadReport, parseReportQuery, reportViews } from "@/server/reports/report";
import { reportWorkbook } from "@/server/reports/workbook";
import { scopeLabel } from "@/server/scope";
import { getActor, getCenterScope } from "@/server/session";

const NO_STORE = "private, no-store";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const notFound = () => new Response(null, { status: 404, headers: { "Cache-Control": NO_STORE } });

/**
 * `GET /api/reports?view=…`: the report the reports page shows for the same address, as an Excel
 * file in the signed-in user's language. Someone who may open no report, or not the one asked
 * for, gets a plain 404. Never cached.
 */
export async function GET(request: Request): Promise<Response> {
  try {
    const actor = await getActor();
    if (!actor || !canEnterArea(actor.role, "admin")) return notFound();
    const sp = Object.fromEntries(new URL(request.url).searchParams);
    if (!reportViews(actor).some((v) => v === sp.view)) return notFound();
    const scope = await getCenterScope(actor);
    const now = new Date();
    const options = await reportOptions(db, actor, scope);
    const q = parseReportQuery(sp, actor, options, now);
    if (!q) return notFound();
    const locale = actor.locale;
    const dict = await getDictionary(locale);
    const [report, branch] = await Promise.all([
      loadReport(db, actor, scope, q, options, dict, locale, now),
      scopeLabel(db, scope, dict.reports.allBranches, locale),
    ]);
    const body = await reportWorkbook(report, q.view === "overview" ? dict.reports.allBranches : branch, locale === "ar");
    const filename = `${q.view}-${q.from ?? "start"}-${q.to}.xlsx`;
    return new Response(body, {
      headers: {
        "Content-Type": XLSX,
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": NO_STORE,
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    // Next's prerender bail-out (headers() during the build) is not a failure: let it through.
    unstable_rethrow(err);
    if (err instanceof AppError) return notFound();
    logServerError("report export", err);
    return new Response(null, { status: 500, headers: { "Cache-Control": NO_STORE } });
  }
}
