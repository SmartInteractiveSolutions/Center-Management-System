import "server-only";
import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import type { ActionResult } from "@/lib/action-result";
import { AppError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { can, type Permission } from "@/lib/permissions";
import { canEnterArea } from "@/lib/roles";
import type { Actor } from "./actor";
import { logServerError } from "./log";
import { isUuid, type CenterScope } from "./scope";
import { getActor, getCenterScope, requireArea } from "./session";

export type Requirement = Permission | ((actor: Actor) => boolean);

function meets(actor: Actor, req?: Requirement): boolean {
  if (req === undefined) return true;
  return typeof req === "function" ? req(actor) : can(actor, req);
}

/**
 * Guard for every Server Action: a signed-in admin-area actor who meets `req`, plus
 * their center scope. Anything else is a `ForbiddenError`. Hiding UI is never the guard.
 */
export async function authorize(
  req?: Requirement,
): Promise<{ actor: Actor; scope: CenterScope }> {
  const actor = await getActor();
  if (!actor || !canEnterArea(actor.role, "admin") || !meets(actor, req)) {
    throw new ForbiddenError();
  }
  return { actor, scope: await getCenterScope(actor) };
}

/**
 * Turns a thrown error into a failed `ActionResult`: coded errors return their code;
 * anything else is logged (never shown) and returns `unknown`. Next.js's own control-flow
 * errors (redirect, not-found) are rethrown first.
 */
function failure(err: unknown): ActionResult<never> {
  unstable_rethrow(err);
  if (err instanceof AppError) {
    return {
      ok: false,
      error: err.payload,
      fieldErrors: err instanceof ValidationError ? err.fieldErrors : undefined,
    };
  }
  logServerError("action", err);
  return { ok: false, error: { code: "unknown" } };
}

/**
 * Runs a mutation and turns its outcome into an `ActionResult`, refreshing the admin
 * layout on success. Read-only actions use `runQuery` instead.
 */
export async function runAction<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    const data = await fn();
    revalidatePath("/[lang]/(admin)/admin", "layout");
    return { ok: true, data };
  } catch (err) {
    return failure(err);
  }
}

/**
 * Like `runAction` but it never revalidates: the same error mapping, no re-render of the
 * admin page. Use it for read-only actions (lookups, data for the browser), and for writes
 * whose screen keeps its own state and must not re-render, such as the attendance take
 * screen's scan, guest and mark actions (`scanAction`, `addGuestAction`, `setMarkAction`):
 * re-rendering the page on every scan would slow the desk down. Every later action that only
 * reads should use this.
 */
export async function runQuery<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    return failure(err);
  }
}

/**
 * Page-side guard: the admin actor and scope, or `null` when the requirement fails (the
 * page then renders `<AdminNotFound />` in place). A missing session still redirects,
 * inside `requireArea`.
 */
export async function guardPage(
  req?: Requirement,
): Promise<{ actor: Actor; scope: CenterScope } | null> {
  const actor = await requireArea("admin");
  if (!meets(actor, req)) return null;
  return { actor, scope: await getCenterScope(actor) };
}

/** A route or form id; anything that isn't a uuid reads as "not found". */
export function parseId(raw: unknown): string {
  if (!isUuid(raw)) throw new NotFoundError();
  return raw;
}

/**
 * A user id from a route or form. Better Auth's ids are not uuids (32 characters of
 * `[a-zA-Z0-9]`, and older rows may differ), so this checks the shape and length only;
 * ownership and scope are the service's job. Anything else reads as "not found".
 */
export function parseUserId(raw: unknown): string {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 128 || !/^[A-Za-z0-9_-]+$/.test(raw)) {
    throw new NotFoundError();
  }
  return raw;
}

/** Runs a loader, turning `NotFoundError` into `null` so the page can render its not-found card. */
export async function loadOrNull<T>(load: () => Promise<T>): Promise<T | null> {
  try {
    return await load();
  } catch (err) {
    if (err instanceof NotFoundError) return null;
    throw err;
  }
}
