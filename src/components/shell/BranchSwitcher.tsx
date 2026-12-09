"use client";

import { Building2 } from "lucide-react";
import { unstable_rethrow } from "next/navigation";
import { useOptimistic, useTransition } from "react";
import { toast } from "sonner";
import { setCenterScope } from "@/app/actions/session";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { dirOf } from "@/i18n/config";
import { useI18n } from "@/i18n/I18nProvider";
import { cn } from "@/lib/utils";

const ALL = "all";

interface BranchSwitcherProps {
  centers: { id: string; name: string }[];
  /** `'all'` or the selected center's id. */
  value: string;
}

/**
 * The developer's and owner's branch picker. Stores the choice through `setCenterScope`,
 * which revalidates the admin area so every screen re-renders for the new scope. On
 * failure the optimistic choice falls back and a toast says so.
 */
export function BranchSwitcher({ centers, value }: BranchSwitcherProps) {
  const { locale, t } = useI18n();
  const [pending, startTransition] = useTransition();
  const [shown, setShown] = useOptimistic(value);

  function choose(next: string) {
    startTransition(async () => {
      setShown(next);
      try {
        await setCenterScope(next);
      } catch (err) {
        unstable_rethrow(err);
        toast.error(t.branch.failed);
      }
    });
  }

  return (
    <Select dir={dirOf(locale)} value={shown} onValueChange={choose}>
      <SelectTrigger
        aria-label={t.branch.label}
        aria-busy={pending || undefined}
        className={cn(
          "h-10 w-full rounded-xl border-brown-800/15 bg-cream/70 font-semibold text-espresso transition-opacity hover:bg-brand-50 data-[state=open]:bg-brand-50 dark:border-white/10 dark:bg-white/5 dark:text-sidebar-foreground dark:hover:bg-white/10 dark:data-[state=open]:bg-white/10 [&_svg]:text-brown-500 dark:[&_svg]:text-brand-300",
          pending && "opacity-70",
        )}
      >
        <Building2 aria-hidden />
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper" align="start">
        <SelectItem value={ALL}>{t.branch.all}</SelectItem>
        {centers.map((c) => (
          <SelectItem key={c.id} value={c.id}>
            {c.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
