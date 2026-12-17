import ExcelJS from "exceljs";
import { unstable_rethrow } from "next/navigation";
import { db } from "@/db/client";
import type { Locale } from "@/i18n/config";
import { getDictionary, type Dictionary } from "@/i18n/get-dictionary";
import { cairoDate } from "@/lib/cairo-today";
import { AppError } from "@/lib/errors";
import { canEnterArea } from "@/lib/roles";
import { campaignResults, type CampaignResultRow } from "@/server/campaigns/campaigns";
import { logServerError } from "@/server/log";
import { getActor, getCenterScope } from "@/server/session";

const NO_STORE = "private, no-store";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const notFound = () => new Response(null, { status: 404, headers: { "Cache-Control": NO_STORE } });

/**
 * One sheet: name and phone first, under the titles of the numbers template, so the file can be
 * uploaded as it is into a new campaign; then each number's result, its reason and when it
 * arrived (Cairo time). Every value is text, never a formula.
 */
async function workbook(
  rows: CampaignResultRow[],
  t: Dictionary["client"]["campaigns"],
  locale: Locale,
): Promise<Uint8Array<ArrayBuffer>> {
  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet(t.results.sheet, { views: [{ rightToLeft: locale === "ar" }] });
  sheet.columns = [
    { header: t.template.name, key: "name", width: 28 },
    { header: t.template.phone, key: "mobile", width: 18, style: { numFmt: "@" } },
    { header: t.results.result, key: "result", width: 18 },
    { header: t.results.reason, key: "reason", width: 48 },
    { header: t.results.time, key: "time", width: 22 },
  ];
  const time = new Intl.DateTimeFormat(locale === "ar" ? "ar-EG-u-nu-latn" : "en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Africa/Cairo",
  });
  for (const r of rows) {
    sheet.addRow({
      name: r.name ?? "",
      mobile: r.mobile,
      result: t.recipientStatus[r.status],
      reason: r.status === "failed" || r.status === "unconfirmed" || r.status === "queued" ? (r.error ?? "") : "",
      time: r.sentAt ? time.format(r.sentAt) : "",
    });
  }
  sheet.getRow(1).font = { bold: true };
  const written = new Uint8Array(await wb.xlsx.writeBuffer());
  const bytes = new Uint8Array(written.byteLength);
  bytes.set(written);
  return bytes;
}

/**
 * `GET /api/campaigns/results?id=<campaign>&status=<shown status>`: a campaign's numbers with
 * their results as an Excel file, all of them or those of one status. Needs a signed-in admin
 * who may view campaigns, with the campaign's branch in their scope; anything else is a plain
 * 404. Never cached.
 */
export async function GET(request: Request): Promise<Response> {
  try {
    const actor = await getActor();
    if (!actor || !canEnterArea(actor.role, "admin")) return notFound();
    const params = new URL(request.url).searchParams;
    const scope = await getCenterScope(actor);
    const rows = await campaignResults(db, actor, scope, params.get("id") ?? "", params.get("status"));
    const dict = await getDictionary(actor.locale);
    const body = await workbook(rows, dict.client.campaigns, actor.locale);
    return new Response(body, {
      headers: {
        "Content-Type": XLSX,
        "Content-Disposition": `attachment; filename="campaign-results-${cairoDate(new Date())}.xlsx"`,
        "Cache-Control": NO_STORE,
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    // Next's prerender bail-out (headers() during the build) is not a failure: let it through.
    unstable_rethrow(err);
    if (err instanceof AppError) return notFound();
    logServerError("campaign results export", err);
    return new Response(null, { status: 500, headers: { "Cache-Control": NO_STORE } });
  }
}
