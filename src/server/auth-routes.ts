/**
 * The ONLY Better Auth HTTP paths reachable from the outside. Everything else under
 * /api/auth returns a bare 404 before Better Auth sees it.
 *
 * The app signs in, signs out and reads sessions through server-side `auth.api`
 * calls (server actions / server components), so the browser needs no HTTP auth
 * endpoint except reading and ending its own session. An allowlist (not a blocklist)
 * keeps every current and future plugin endpoint closed by default: public sign-up,
 * HTTP sign-in (which would bypass the login throttle), the admin plugin, the
 * is-username-available oracle, and self-service change-password / update-user /
 * change-email / delete-user.
 *
 * Pure module (no server-only imports): safe for tests and the route handler alike.
 */
export const ALLOWED_AUTH_PATHS: ReadonlySet<string> = new Set([
  "/api/auth/get-session",
  "/api/auth/sign-out",
  "/api/auth/ok",
]);

/**
 * Canonicalizes a pathname before matching (defense in depth): percent-decoding,
 * lowercasing, collapsing repeated slashes and dropping a trailing slash. A raw
 * variant that canonicalizes to an allowed path can only ever reach that endpoint
 * (Better Auth's strict router 404s the variant itself, or normalizes it to the same).
 */
function canonicalize(pathname: string): string {
  let decoded = pathname;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    // Malformed escapes: match on the raw value (which then matches nothing).
  }
  const collapsed = decoded.toLowerCase().replace(/\/{2,}/g, "/");
  return collapsed.length > 1 ? collapsed.replace(/\/$/, "") : collapsed;
}

export function isAllowedAuthPath(pathname: string): boolean {
  return ALLOWED_AUTH_PATHS.has(canonicalize(pathname));
}

type Handler = (request: Request) => Promise<Response>;

/** Wraps a Better Auth handler so only allowlisted paths reach it; the rest get a bare 404. */
export function withAllowedAuthPaths(handler: Handler): Handler {
  return async (request) => {
    if (!isAllowedAuthPath(new URL(request.url).pathname)) {
      return new Response(null, { status: 404 });
    }
    return handler(request);
  };
}
