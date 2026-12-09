import { ValidationError, type ErrorCode } from "@/lib/errors";

const MAX_CAUSE_DEPTH = 5;

/** The Postgres SQLSTATE and constraint behind a driver error, found by walking `cause`. */
export function pgErrorInfo(err: unknown): { code: string; constraint?: string } | null {
  let current: unknown = err;
  for (let depth = 0; depth <= MAX_CAUSE_DEPTH; depth++) {
    if (typeof current !== "object" || current === null) return null;
    const { code, constraint, cause } = current as {
      code?: unknown;
      constraint?: unknown;
      cause?: unknown;
    };
    if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) {
      return { code, constraint: typeof constraint === "string" ? constraint : undefined };
    }
    current = cause;
  }
  return null;
}

/**
 * Turns a constraint violation into a coded `ValidationError`; anything else is rethrown
 * unchanged. Unique (23505) and check (23514) violations need a mapped constraint; a
 * foreign-key violation (23503, or 23001 for ON DELETE RESTRICT) reads as "in use".
 */
export function translateDbError(
  err: unknown,
  map: Record<string, { code: ErrorCode; field?: string }>,
): never {
  const info = pgErrorInfo(err);
  if (info) {
    const mapped = info.constraint ? map[info.constraint] : undefined;
    if ((info.code === "23505" || info.code === "23514") && mapped) {
      throw new ValidationError(
        mapped.code,
        mapped.field ? { [mapped.field]: { code: mapped.code } } : undefined,
      );
    }
    if (info.code === "23503" || info.code === "23001") {
      throw new ValidationError(mapped?.code ?? "inUse");
    }
  }
  throw err;
}
