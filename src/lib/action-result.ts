import type { ErrorPayload } from "./errors";

/** What a Server Action returns: data, or a coded error (never translated text). */
export type ActionResult<T = void> =
  | { ok: true; data: T }
  | { ok: false; error: ErrorPayload; fieldErrors?: Record<string, ErrorPayload> };
