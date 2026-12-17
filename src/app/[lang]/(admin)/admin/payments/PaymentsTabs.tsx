import Link from "next/link";
import { localizePath, type Locale } from "@/i18n/config";
import type { Dictionary } from "@/i18n/get-dictionary";
import { cn } from "@/lib/utils";

const TABS = [
  { key: "receipts", href: "/admin/payments" },
  { key: "requirements", href: "/admin/payments/requirements" },
] as const;

/** The «المدفوعات» page's sections, as links. */
export function PaymentsTabs({
  locale,
  active,
  t,
}: {
  locale: Locale;
  active: (typeof TABS)[number]["key"];
  t: Dictionary["client"]["payments"]["tabs"];
}) {
  return (
    <nav aria-label={t.label} className="flex gap-1 border-b border-border">
      {TABS.map((tab) => (
        <Link
          key={tab.key}
          href={localizePath(locale, tab.href)}
          aria-current={tab.key === active ? "page" : undefined}
          className={cn(
            "-mb-px border-b-2 px-3 py-2 text-sm font-medium",
            tab.key === active
              ? "border-primary text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground",
          )}
        >
          {t[tab.key]}
        </Link>
      ))}
    </nav>
  );
}
