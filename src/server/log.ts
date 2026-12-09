import { DrizzleQueryError } from "drizzle-orm/errors";

/**
 * Safe server-side error logging.
 *
 * Drizzle's `DrizzleQueryError` message embeds the SQL and its `params:` (which can
 * hold a password hash, a session token or personal data). We never log a whole
 * error object or such a message: only the driver error's code and message.
 *
 * Pure module (no server-only import) so the seed CLI can use it too.
 */

const MAX_MESSAGE_LENGTH = 300;
const MAX_CAUSE_DEPTH = 5;

/** An Error, or an error-like driver value such as the Neon WebSocket's `ErrorEvent`. */
type ErrorLike = { message: string; code?: unknown };

function isErrorLike(value: unknown): value is ErrorLike {
  return (
    value instanceof Error ||
    (typeof value === "object" &&
      value !== null &&
      typeof (value as { message?: unknown }).message === "string")
  );
}

function errorCode(err: ErrorLike): string | undefined {
  const code = (err as { code?: unknown }).code;
  return typeof code === "string" || typeof code === "number" ? String(code) : undefined;
}

function looksLikeQueryDump(message: string): boolean {
  return /failed query|params:/i.test(message);
}

function isQueryError(err: Error): boolean {
  return err instanceof DrizzleQueryError || looksLikeQueryDump(err.message);
}

function format(err: ErrorLike): string {
  const code = errorCode(err);
  const message = looksLikeQueryDump(err.message)
    ? "database query failed"
    : err.message.slice(0, MAX_MESSAGE_LENGTH);
  return code ? `[${code}] ${message}` : message;
}

/** A one-line, secret-free description of `err` (code + message; query errors via their cause). */
export function describeError(err: unknown): string {
  if (!(err instanceof Error)) return "unknown error";

  // Walk the cause chain to the first query error, if any: its driver cause is the
  // useful (and safe) part.
  let current: unknown = err;
  for (let depth = 0; current instanceof Error && depth < MAX_CAUSE_DEPTH; depth++) {
    if (isQueryError(current)) {
      const cause = current.cause;
      if (isErrorLike(cause) && !(cause instanceof Error && isQueryError(cause))) {
        return `database query failed: ${format(cause)}`;
      }
      return "database query failed";
    }
    current = current.cause;
  }
  return format(err);
}

/** Logs `context: <describeError(err)>` as a single string. Never logs the error object. */
export function logServerError(context: string, err: unknown): void {
  console.error(`${context}: ${describeError(err)}`);
}
