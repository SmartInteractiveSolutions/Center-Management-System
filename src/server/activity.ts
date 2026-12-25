import { activityLog } from "@/db/schema";
import type { Executor } from "@/db/types";
import type { Actor } from "./actor";

/** What happened, as a stable key (never prose). Later tasks add their own actions. */
export const ACTIVITY_ACTIONS = [
  "branch.create",
  "branch.update",
  "branch.activate",
  "branch.deactivate",
  "branch.delete",
  "branch.restore",
  "branch.purge",
  "level.create",
  "level.update",
  "level.delete",
  "subject.create",
  "subject.update",
  "subject.delete",
  "room.create",
  "room.update",
  "room.delete",
  "teacher.create",
  "teacher.update",
  "teacher.activate",
  "teacher.deactivate",
  "teacher.delete",
  "teacher.photo",
  "group.create",
  "group.update",
  "group.activate",
  "group.deactivate",
  "group.pause.create",
  "group.pause.delete",
  "account.create",
  "account.update",
  "account.permission_set",
  "account.password_reset",
  "account.activate",
  "account.deactivate",
  "permission_set.create",
  "permission_set.update",
  "permission_set.delete",
  "card_batch.create",
  "student.register",
  "student.update",
  "student.activate",
  "student.deactivate",
  "student.delete",
  "student.restore",
  "student.card_replace",
  "student.card_reprint",
  "parent.create",
  "parent.update",
  "parent.restore",
  "parent.delete",
  "enrollment.create",
  "enrollment.end",
  "enrollment.fee",
  "login.create",
  "login.password_reset",
  "login.activate",
  "login.deactivate",
  "term_cleanup.start",
  "term_cleanup.undo",
  "term_cleanup.purge",
  "social_link.create",
  "social_link.update",
  "social_link.delete",
  "social_link.move",
  "whatsapp_connection.create",
  "whatsapp_connection.update",
  "whatsapp_connection.delete",
  "campaign.create",
  "campaign.start",
  "campaign.resume",
  "campaign.resend",
  "campaign.pause",
  "campaign.autoPause",
  "campaign.cancel",
  "campaign.delete",
  "campaign.test",
  "attendance.open",
  "attendance.close",
  "attendance.reopen",
  "attendance.autoClose",
  "attendance.guest",
  "attendance.change",
  "charge.autoWaive",
  "charge.waive",
  "charge.adjust",
  "payment.collect",
  "payment.void",
  "payment.refund",
  "requirement.create",
  "requirement.update",
  "requirement.delete",
  "requirement.optIn",
  "requirement.optOut",
  "exam.create",
  "exam.update",
  "exam.delete",
  "exam.grades",
] as const;
export type ActivityAction = (typeof ACTIVITY_ACTIONS)[number];

export type ActivityEntry = {
  /** Only the user id is written; automatic jobs pass null. */
  actor: Pick<Actor, "userId"> | null;
  centerId: string | null;
  action: ActivityAction;
  entity: string;
  entityId: string | null;
  /** Names and counts only: never passwords or secrets. */
  details?: Record<string, unknown>;
};

/** Writes one activity-log row on `ex`, so it commits or rolls back with the change it records. */
export async function recordActivity(ex: Executor, e: ActivityEntry): Promise<void> {
  await ex.insert(activityLog).values({
    centerId: e.centerId,
    userId: e.actor?.userId ?? null,
    action: e.action,
    entity: e.entity,
    entityId: e.entityId,
    details: e.details ?? {},
  });
}
