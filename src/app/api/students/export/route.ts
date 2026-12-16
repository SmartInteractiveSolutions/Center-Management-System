import ExcelJS from "exceljs";
import { unstable_rethrow } from "next/navigation";
import { db } from "@/db/client";
import type { Locale } from "@/i18n/config";
import { getDictionary, type Dictionary } from "@/i18n/get-dictionary";
import { localName } from "@/i18n/local-name";
import { cairoDate } from "@/lib/cairo-today";
import { AppError } from "@/lib/errors";
import { groupDisplayName } from "@/lib/group-name";
import { canRunTermCleanup } from "@/lib/permissions";
import { canEnterArea } from "@/lib/roles";
import { logServerError } from "@/server/log";
import { getActor, getCenterScope } from "@/server/session";
import { studentsExport, type StudentsExport } from "@/server/students/term-cleanup";

const NO_STORE = "private, no-store";
/** Money cells: pounds as numbers, so the sheet can add them up. */
const MONEY = "#,##0.00";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const notFound = () => new Response(null, { status: 404, headers: { "Cache-Control": NO_STORE } });

/** The two sheets, in the signed-in user's language. Every value is text or a number, never a formula. */
async function workbook(
  data: StudentsExport,
  t: Dictionary["studentsExport"],
  locale: Locale,
): Promise<Uint8Array<ArrayBuffer>> {
  const wb = new ExcelJS.Workbook();
  const views = [{ rightToLeft: locale === "ar" }];

  const studentsSheet = wb.addWorksheet(t.studentsSheet, { views });
  studentsSheet.columns = [
    { header: t.id, key: "code", width: 12 },
    { header: t.name, key: "fullName", width: 28 },
    { header: t.level, key: "level", width: 18 },
    { header: t.groups, key: "groups", width: 48 },
    { header: t.parentName, key: "parentName", width: 24 },
    { header: t.parentPhone, key: "parentPhone", width: 16 },
    { header: t.parentPhone2, key: "parentPhone2", width: 16 },
    { header: t.studentPhone, key: "phone", width: 16 },
    { header: t.status, key: "status", width: 12 },
    { header: t.owes, key: "owes", width: 12, style: { numFmt: MONEY } },
    { header: t.credit, key: "credit", width: 12, style: { numFmt: MONEY } },
  ];
  for (const s of data.students) {
    studentsSheet.addRow({
      code: s.code,
      fullName: s.fullName,
      level: localName(s.level, locale),
      // One group per line: a group's own name already uses the list separator for its days.
      groups: s.groups.map((g) => groupDisplayName(g, locale)).join("\n"),
      parentName: s.parentName,
      parentPhone: s.parentPhone,
      parentPhone2: s.parentPhone2 ?? "",
      phone: s.phone ?? "",
      status: t[s.status],
      owes: s.owes / 100,
      credit: s.credit / 100,
    });
  }
  studentsSheet.getColumn("groups").alignment = { wrapText: true, vertical: "top" };

  const parentsSheet = wb.addWorksheet(t.parentsSheet, { views });
  parentsSheet.columns = [
    { header: t.parent, key: "name", width: 28 },
    { header: t.phone, key: "phone", width: 16 },
    { header: t.phone2, key: "phone2", width: 16 },
    { header: t.children, key: "children", width: 14 },
    { header: t.status, key: "status", width: 12 },
  ];
  for (const p of data.parents) {
    parentsSheet.addRow({
      name: p.name,
      phone: p.phone,
      phone2: p.phone2 ?? "",
      children: p.children,
      status: p.deleted ? t.deleted : "",
    });
  }

  for (const sheet of [studentsSheet, parentsSheet]) sheet.getRow(1).font = { bold: true };
  const written = new Uint8Array(await wb.xlsx.writeBuffer());
  const bytes = new Uint8Array(written.byteLength);
  bytes.set(written);
  return bytes;
}

/**
 * `GET /api/students/export?center=<id>`: one branch's students and parents (deleted ones
 * marked, never those an earlier clean-up hid) as an Excel file, taken before a new-term clean-up. Needs a signed-in admin who may run the
 * clean-up, with that branch in their scope; anything else is a plain 404. Never cached.
 */
export async function GET(request: Request): Promise<Response> {
  try {
    const actor = await getActor();
    if (!actor || !canEnterArea(actor.role, "admin") || !canRunTermCleanup(actor)) return notFound();
    const centerId = new URL(request.url).searchParams.get("center") ?? "";
    const scope = await getCenterScope(actor);
    const data = await studentsExport(db, actor, scope, centerId);
    const dict = await getDictionary(actor.locale);
    const body = await workbook(data, dict.studentsExport, actor.locale);
    const filename = `students-${data.center.code}-${cairoDate(new Date())}.xlsx`;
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
    logServerError("students export", err);
    return new Response(null, { status: 500, headers: { "Cache-Control": NO_STORE } });
  }
}
