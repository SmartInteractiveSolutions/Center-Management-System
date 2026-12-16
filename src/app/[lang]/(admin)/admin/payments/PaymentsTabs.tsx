import Link from "next/link";
import { localizePath, type Locale } from "@/i18n/config";
import type { Dictionary } from "@/i18n/get-dictionary";
import { cn } from "@/lib/utils";

/** The requirements page («متطلبات الدفع», spec §5.8) isn't built yet; its tab shows once it is. */
const REQUIREMENTS_BUILT = false;

const TABS = [
  { key: "receipts", href: "/admin/payments", built: true },
  { key: "requirements", href: "/admin/payments/requirements", built: REQUIREMENTS_BUILT },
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
      {TABS.filter((tab) => tab.built).map((tab) => (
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
