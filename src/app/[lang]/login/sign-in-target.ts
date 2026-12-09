import type { Locale } from "@/i18n/config";
import { postSignInPath, type Role } from "@/lib/roles";

/**
 * Where a successful sign-in goes, and how. With JavaScript (the form sent `js=1`) the
 * action returns `{ redirectTo }` so the form can navigate at once and play its welcome
 * over the navigation; without it, `null` tells the action to call `redirect()` itself.
 * Either way the target is the actor's home in their saved language.
 */
export function signInTarget(
  actor: { role: Role; locale: Locale },
  viaScript: boolean,
): { redirectTo: string } | null {
  return viaScript ? { redirectTo: postSignInPath(actor) } : null;
}
