import { can, canAny, type PermissionHolder } from "@/lib/permissions";

/** Which dashboard areas the actor's permissions open (the rooms card is carry-over M2). */
export function dashboardAccess(who: PermissionHolder) {
  return {
    /** The rooms card: today's sessions as room, time and enrolled/capacity. */
    showRooms: canAny(who, ["groups.view", "rooms.view"]),
    /** The sessions card names groups, subjects and teachers. */
    showSessions: can(who, "groups.view"),
    /** The students count. */
    showStudents: can(who, "students.view"),
    /** The latest receipts. */
    showPayments: can(who, "payments.view"),
  };
}
