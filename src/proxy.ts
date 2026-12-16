import { NextResponse, type NextRequest } from "next/server";
import { LOCALE_COOKIE } from "@/i18n/config";
import { resolveLocaleRedirect } from "@/i18n/routing";

/**
 * Every page lives under `/ar` or `/en`. A path without a locale is redirected (307)
 * to the same path and query under the saved language (cookie), else Arabic. The
 * browser's Accept-Language is deliberately ignored.
 */
export function proxy(request: NextRequest): NextResponse | undefined {
  const target = resolveLocaleRedirect(
    request.nextUrl.pathname,
    request.cookies.get(LOCALE_COOKIE)?.value,
  );
  if (target === null) return undefined;
  return NextResponse.redirect(new URL(target + request.nextUrl.search, request.url));
}

export const config = {
  // Everything except API routes (`/api`, `/api/...`), Next.js internals (`/_next/...`),
  // Vercel Workflow's own routes (`/.well-known/workflow/...`), the top-level entries of `public/` (today only `brand/`), the app's favicon and the
  // metadata files served from `src/app` (`robots.ts`, `sitemap.ts`).
  // Any other path, dotted or not, gets a locale. Adding a top-level entry to `public/`,
  // or a metadata file to `src/app` (manifest, icon, ...), means adding it here
  // (tests/proxy.test.ts fails until you do).
  matcher: ["/((?!api/|api$|_next/|\\.well-known/workflow/|brand/|fonts/|favicon\\.ico$|robots\\.txt$|sitemap\\.xml$).*)"],
};
