import type { IconName } from "@/components/shell/icons";
import { can, type Permission, type PermissionHolder } from "@/lib/permissions";
import { areaOf, isAllCentersRole, type Role } from "@/lib/roles";

export type NavKey =
  | "dashboard"
  | "attendance"
  | "collectPayment"
  | "todaySchedule"
  | "students"
  | "parents"
  | "teachers"
  | "staff"
  | "groups"
  | "rooms"
  | "exams"
  | "payments"
  | "reports"
  | "branches"
  | "settings"
  | "activityLog";

export type NavGroupKey = "main" | "daily" | "people" | "academic" | "finance" | "admin";

export interface NavItem {
  key: NavKey;
  /** Path without the locale, e.g. `/admin/rooms`. */
  href: string;
  icon: IconName;
  /** Visible when the holder has at least one of these. Omitted: everyone in the admin area. */
  anyOf?: readonly Permission[];
  /** Visible only to roles that work across all centers. */
  allCentersOnly?: boolean;
  /** False while the page does not exist yet. */
  built: boolean;
}

export interface NavGroup {
  key: NavGroupKey;
  items: readonly NavItem[];
}

export interface VisibleItem extends NavItem {
  soon: boolean;
}

export interface VisibleGroup {
  key: NavGroupKey;
  items: VisibleItem[];
}

export const NAV_GROUPS: readonly NavGroup[] = [
  {
    key: "main",
    items: [{ key: "dashboard", href: "/admin", icon: "LayoutDashboard", built: true }],
  },
  {
    key: "daily",
    items: [
      { key: "attendance", href: "/admin/attendance", icon: "ClipboardCheck", anyOf: ["attendance.take"], built: false },
      { key: "collectPayment", href: "/admin/payments/collect", icon: "Wallet", anyOf: ["payments.collect"], built: false },
      { key: "todaySchedule", href: "/admin/schedule", icon: "CalendarClock", anyOf: ["groups.view"], built: false },
    ],
  },
  {
    key: "people",
    items: [
      { key: "students", href: "/admin/students", icon: "GraduationCap", anyOf: ["students.view"], built: false },
      { key: "parents", href: "/admin/parents", icon: "Users", anyOf: ["students.view"], built: false },
      { key: "teachers", href: "/admin/teachers", icon: "UserRoundPen", anyOf: ["settings.manage"], built: true },
      { key: "staff", href: "/admin/staff", icon: "IdCard", anyOf: ["accounts.manage"], built: true },
    ],
  },
  {
    key: "academic",
    items: [
      { key: "groups", href: "/admin/groups", icon: "UsersRound", anyOf: ["groups.view"], built: true },
      { key: "rooms", href: "/admin/rooms", icon: "DoorOpen", anyOf: ["settings.manage"], built: true },
      { key: "exams", href: "/admin/exams", icon: "ClipboardPen", anyOf: ["exams.manage", "grades.enter"], built: false },
    ],
  },
  {
    key: "finance",
    items: [
      { key: "payments", href: "/admin/payments", icon: "Receipt", anyOf: ["payments.collect", "payments.void"], built: false },
      { key: "reports", href: "/admin/reports", icon: "ChartColumn", anyOf: ["reports.financial", "reports.attendance"], built: false },
    ],
  },
  {
    key: "admin",
    items: [
      { key: "branches", href: "/admin/branches", icon: "Building2", allCentersOnly: true, built: true },
      { key: "settings", href: "/admin/settings", icon: "Settings", anyOf: ["settings.manage"], built: true },
      { key: "activityLog", href: "/admin/activity", icon: "History", anyOf: ["logs.view"], built: false },
    ],
  },
];

/** Pages linked from elsewhere (not the sidebar) that are still to be built. None right now. */
const EXTRA_SOON_HREFS: readonly string[] = [];

/** Roles that see the not-yet-built pages, marked "soon". */
export function showsSoon(role: Role): boolean {
  return role === "developer" || role === "owner";
}

function isVisible(who: PermissionHolder, item: NavItem): boolean {
  if (item.allCentersOnly && !isAllCentersRole(who.role)) return false;
  if (item.anyOf && !item.anyOf.some((p) => can(who, p))) return false;
  if (!item.built && !showsSoon(who.role)) return false;
  return true;
}

/** The groups and items `who` sees in the sidebar, in model order; empty groups are dropped. */
export function visibleNav(
  who: PermissionHolder,
  groups: readonly NavGroup[] = NAV_GROUPS,
): VisibleGroup[] {
  if (areaOf(who.role) !== "admin") return [];
  const out: VisibleGroup[] = [];
  for (const group of groups) {
    const items = group.items
      .filter((item) => isVisible(who, item))
      .map((item) => ({ ...item, soon: !item.built }));
    if (items.length > 0) out.push({ key: group.key, items });
  }
  return out;
}

/** True when `path` (no locale, exact match) is a page that is not built yet. */
export function isSoonHref(path: string): boolean {
  if (EXTRA_SOON_HREFS.includes(path)) return true;
  return NAV_GROUPS.some((g) => g.items.some((i) => !i.built && i.href === path));
}

/**
 * True when the "soon" card may show for `path`: the page is not built and the viewer
 * sees its item in the navigation. Everyone else gets the not-found card.
 */
export function soonPageVisible(who: PermissionHolder, path: string): boolean {
  if (!isSoonHref(path)) return false;
  return visibleNav(who).some((g) => g.items.some((i) => i.href === path));
}
