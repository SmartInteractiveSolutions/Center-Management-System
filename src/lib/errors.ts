import type { ClientDictionary } from "@/i18n/get-dictionary";

/** A key of `client.errors`; the client turns it into text in the page's language. */
export type ErrorCode = keyof ClientDictionary["errors"];

/** A name with an optional English version; the client picks the one for the page's language. */
export type NamedParam = { name: string; nameEn?: string | null };

export type ErrorParam =
  | string
  | number
  | { weekday: number }
  | { time: string }
  | { names: NamedParam[] }
  | { list: string[] };

export type ErrorPayload = { code: ErrorCode; params?: Record<string, ErrorParam> };

/**
 * An error the user may see, as a code plus params. Server Actions can't read the
 * page's language, so services throw codes and client components translate them.
 * `message` is the code, for logs.
 */
export class AppError extends Error {
  readonly payload: ErrorPayload;

  constructor(payload: ErrorPayload) {
    super(payload.code);
    this.name = new.target.name;
    this.payload = payload;
  }
}

export class ForbiddenError extends AppError {
  constructor(code: ErrorCode = "forbidden") {
    super({ code });
  }
}

export class NotFoundError extends AppError {
  constructor() {
    super({ code: "notFound" });
  }
}

export class ValidationError extends AppError {
  readonly fieldErrors?: Record<string, ErrorPayload>;

  constructor(error: ErrorPayload | ErrorCode, fieldErrors?: Record<string, ErrorPayload>) {
    super(typeof error === "string" ? { code: error } : error);
    this.fieldErrors = fieldErrors;
  }
}
