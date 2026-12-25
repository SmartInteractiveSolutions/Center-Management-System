import type { Locale } from "@/i18n/config";
import type { Dictionary } from "@/i18n/get-dictionary";
import { interpolate } from "@/i18n/interpolate";
import { groupDisplayName } from "@/lib/group-name";
import { formatMoneyPiasters } from "@/lib/money";
import type { ActivityRow } from "@/server/activity-reads";

/** The action in words; one this version doesn't know shows its key rather than nothing. */
export function activityTitle(action: string, dict: Dictionary): string {
  const actions: Record<string, string> = dict.activity.actions;
  return Object.hasOwn(actions, action) ? actions[action] : action;
}

/** What the action was about, as short facts: whose, how much, from what to what, and why. */
export function activityFacts(r: ActivityRow, dict: Dictionary, locale: Locale): string[] {
  const t = dict.activity.facts;
  const d = r.details;
  const text = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);
  const money = (v: unknown) => (typeof v === "number" ? formatMoneyPiasters(v, locale) : null);
  const statuses: Record<string, string> = dict.client.attendance.status;
  const status = (v: unknown) => (typeof v === "string" && Object.hasOwn(statuses, v) ? statuses[v] : null);
  const change = (from: string | null, to: string | null) => (from && to ? interpolate(t.change, { from, to }) : null);

  const moved =
    r.action === "charge.adjust"
      ? change(money(d.from), money(d.to))
      : r.action === "enrollment.fee"
        ? change(money(d.from) ?? t.groupFee, money(d.to) ?? t.groupFee)
        : r.action === "attendance.change"
          ? change(status(d.from), status(d.to))
          : r.action === "student.card_replace"
            ? change(text(d.from), text(d.to))
            : null;

  return [
    r.studentName ?? text(d.name) ?? text(d.label) ?? text(d.title) ?? r.campaignName ?? text(d.student),
    // A title or a name beside the student's own.
    r.studentName ? text(d.title) : null,
    r.action === "student.card_replace" ? null : text(d.code),
    text(d.username),
    r.group ? groupDisplayName(r.group, locale) : null,
    typeof d.receiptNo === "number" ? interpolate(t.receipt, { no: d.receiptNo }) : null,
    money(d.amount),
    moved,
    r.action === "attendance.guest" ? status(d.status) : null,
    typeof d.markedAbsent === "number" ? interpolate(t.markedAbsent, { count: d.markedAbsent }) : null,
    typeof d.numbers === "number" ? interpolate(t.numbers, { count: d.numbers }) : null,
    typeof d.recipients === "number" ? interpolate(t.numbers, { count: d.recipients }) : null,
    typeof d.grades === "number" ? interpolate(t.grades, { count: d.grades }) : null,
    text(d.first) && text(d.last) ? `${d.first} – ${d.last}` : null,
    text(d.set),
    // The automatic pause's reason is a key, not words.
    text(d.reason) && r.action !== "campaign.autoPause" ? interpolate(t.reason, { reason: String(d.reason) }) : null,
  ].filter((x): x is string => x !== null);
}

/** The page of what the action was about, when there is one to open. */
export function activityHref(r: Pick<ActivityRow, "action" | "entity" | "entityId">): string | null {
  if (!r.entityId || r.action.endsWith(".delete") || r.action.endsWith(".purge")) return null;
  switch (r.entity) {
    case "student":
      return `/admin/students/${r.entityId}`;
    case "parent":
      return `/admin/parents/${r.entityId}`;
    case "group":
      return `/admin/groups/${r.entityId}`;
    case "campaign":
      return `/admin/campaigns/${r.entityId}`;
    case "class_session":
      return `/admin/attendance/${r.entityId}`;
    case "requirement":
      return `/admin/payments/requirements/${r.entityId}`;
    case "exam":
      return `/admin/exams/${r.entityId}`;
    default:
      return null;
  }
}
