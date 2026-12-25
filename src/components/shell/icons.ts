import { createElement } from "react";
import {
  Banknote,
  BookOpenCheck,
  Building2,
  CalendarClock,
  CalendarSync,
  CalendarX,
  ChartColumn,
  Circle,
  ClipboardCheck,
  ClipboardPen,
  CreditCard,
  DoorOpen,
  FolderPlus,
  GraduationCap,
  HandCoins,
  History,
  House,
  IdCard,
  LayoutDashboard,
  Megaphone,
  Receipt,
  ReceiptText,
  ScanBarcode,
  Settings,
  ShieldCheck,
  Smartphone,
  Users,
  UsersRound,
  UserRoundPen,
  Wallet,
  type LucideIcon,
  type LucideProps,
} from "lucide-react";

/**
 * Lucide icon names used by `NAV_GROUPS` and `TILES` (which stay plain data) mapped
 * to their components. Explicit so only these icons are bundled.
 */
const ICONS = {
  Banknote,
  BookOpenCheck,
  Building2,
  CalendarClock,
  CalendarSync,
  CalendarX,
  ChartColumn,
  ClipboardCheck,
  ClipboardPen,
  CreditCard,
  DoorOpen,
  FolderPlus,
  GraduationCap,
  HandCoins,
  History,
  House,
  IdCard,
  LayoutDashboard,
  Megaphone,
  Receipt,
  ReceiptText,
  ScanBarcode,
  Settings,
  ShieldCheck,
  Smartphone,
  Users,
  UsersRound,
  UserRoundPen,
  Wallet,
} as const satisfies Record<string, LucideIcon>;

/** The names `ICONS` can resolve. */
export type IconName = keyof typeof ICONS;

/** The icon component for `name`; a plain circle if the name is unknown. */
export function iconFor(name: string): LucideIcon {
  return (ICONS as Record<string, LucideIcon>)[name] ?? Circle;
}

/** Renders the lucide icon called `name` (see `iconFor`). */
export function NamedIcon({ name, ...props }: LucideProps & { name: string }) {
  return createElement(iconFor(name), props);
}
