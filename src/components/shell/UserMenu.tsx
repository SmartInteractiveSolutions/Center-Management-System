"use client";

import { ChevronDown, ExternalLink, KeyRound, LogOut, UserRound } from "lucide-react";
import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { logout } from "@/app/actions/session";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { dirOf, localizePath } from "@/i18n/config";
import { useI18n } from "@/i18n/I18nProvider";
import { interpolate } from "@/i18n/interpolate";

interface UserMenuProps {
  name: string;
  /** What the user signs in with: their email, or their username when they have none. */
  login: string;
}

/** Avatar button with the account actions: change password and sign out. */
export function UserMenu({ name, login }: UserMenuProps) {
  const { locale, t } = useI18n();
  const [pending, startTransition] = useTransition();
  const initial = Array.from(name.trim())[0];

  function signOut() {
    startTransition(async () => {
      try {
        await logout();
      } catch (err) {
        // The redirect to the login page arrives as a thrown error; let it through.
        unstable_rethrow(err);
        toast.error(t.account.signOutFailed);
      }
    });
  }

  return (
    <DropdownMenu dir={dirOf(locale)}>
      <DropdownMenuTrigger
        aria-label={interpolate(t.account.menu, { name })}
        className="flex shrink-0 items-center gap-2 rounded-full p-1 transition-colors outline-none hover:bg-brand-50 focus-visible:ring-3 focus-visible:ring-ring/60 data-[state=open]:bg-brand-50 md:pe-2.5 dark:hover:bg-white/10 dark:data-[state=open]:bg-white/10"
      >
        <span
          aria-hidden
          className="grid size-8 place-items-center rounded-full bg-primary text-sm font-black text-primary-foreground"
        >
          {initial ?? <UserRound className="size-4" />}
        </span>
        <span className="hidden max-w-36 truncate text-sm font-bold text-espresso md:block dark:text-foreground">
          {name}
        </span>
        <ChevronDown
          aria-hidden
          className="hidden size-4 text-brown-500 md:block dark:text-muted-foreground"
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={8} className="w-60">
        <DropdownMenuLabel className="flex flex-col gap-0.5 px-2 py-1.5">
          <span className="truncate text-sm font-bold text-foreground">{name}</span>
          {/* self-start: sits at the menu's inline-start even though the text is LTR. */}
          <bdi dir="ltr" className="max-w-full self-start truncate text-xs text-muted-foreground">
            {login}
          </bdi>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link href={localizePath(locale, "/admin/account/password")}>
            <KeyRound aria-hidden />
            {t.account.changePassword}
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <a href={localizePath(locale, "/")} target="_blank" rel="noopener noreferrer">
            <ExternalLink aria-hidden className="rtl:-scale-x-100" />
            {t.account.website}
          </a>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" disabled={pending} onSelect={signOut}>
          <LogOut aria-hidden className="rtl:rotate-180" />
          {t.account.signOut}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
