import type { z } from "zod";
import en from "@/i18n/dictionaries/en.json";
import { ValidationError, type ErrorCode, type ErrorPayload } from "@/lib/errors";

function isErrorCode(message: string): message is ErrorCode {
  return Object.hasOwn(en.client.errors, message);
}

/**
 * Parses `input`; on failure throws `ValidationError("invalid", fieldErrors)`. Schemas
 * pass an `ErrorCode` as each issue's message; any other message reads as "invalid".
 * Field errors are keyed by the issue's first path segment; the first issue wins.
 * `maxLengths` (field -> limit) adds `{ max }` params to that field's `tooLong` errors.
 */
export function parseInput<T>(
  schema: z.ZodType<T>,
  input: unknown,
  options?: { maxLengths?: Readonly<Record<string, number>> },
): T {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const fieldErrors: Record<string, ErrorPayload> = {};
  for (const issue of result.error.issues) {
    if (issue.path.length === 0) continue;
    const key = String(issue.path[0]);
    if (key in fieldErrors) continue;
    const code = isErrorCode(issue.message) ? issue.message : "invalid";
    const max = options?.maxLengths?.[key];
    fieldErrors[key] = code === "tooLong" && max !== undefined ? { code, params: { max } } : { code };
  }
  throw new ValidationError("invalid", fieldErrors);
}
