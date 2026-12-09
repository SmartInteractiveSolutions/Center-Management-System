import { toNextJsHandler } from "better-auth/next-js";
import { auth } from "@/server/auth";
import { withAllowedAuthPaths } from "@/server/auth-routes";

const handlers = toNextJsHandler(auth);

// Only GET/POST are exported, and only get-session, sign-out and ok reach Better Auth;
// every other /api/auth path returns 404 (see ALLOWED_AUTH_PATHS in auth-routes).
export const GET = withAllowedAuthPaths(handlers.GET);
export const POST = withAllowedAuthPaths(handlers.POST);
