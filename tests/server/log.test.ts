import { afterEach, describe, expect, it, vi } from "vitest";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { describeError, logServerError } from "@/server/log";

const HASH = "$scrypt$deadbeefcafebabe-super-secret-hash";

function queryError() {
  const cause = Object.assign(
    new Error('duplicate key value violates unique constraint "user_single_owner"'),
    { code: "23505", detail: `Key (password)=(${HASH}) already exists.` },
  );
  return new DrizzleQueryError(
    'insert into "account" ("id", "password") values ($1, $2)',
    ["acc-1", HASH],
    cause,
  );
}

describe("describeError", () => {
  it("reports a Drizzle query error by its driver cause's code and message only", () => {
    const text = describeError(queryError());
    expect(text).toContain("23505");
    expect(text).toContain('duplicate key value violates unique constraint "user_single_owner"');
    expect(text).not.toContain(HASH);
    expect(text).not.toContain("params");
    expect(text).not.toContain("Failed query");
    expect(text).not.toContain("insert into");
  });

  it("finds a query error nested as another error's cause", () => {
    const wrapped = new Error("createUser failed", { cause: queryError() });
    const text = describeError(wrapped);
    expect(text).not.toContain(HASH);
    expect(text).toContain("23505");
  });

  it("reports a non-Error driver cause (e.g. the Neon WebSocket ErrorEvent) by its message", () => {
    const cause = { type: "error", message: "connect ECONNREFUSED 127.0.0.1:443", target: {} };
    const err = new DrizzleQueryError("select $1", [HASH], cause as unknown as Error);
    const text = describeError(err);
    expect(text).toBe("database query failed: connect ECONNREFUSED 127.0.0.1:443");
  });

  it("never echoes a 'Failed query' / params string from a plain error message", () => {
    const text = describeError(new Error(`Failed query: select 1\nparams: ${HASH}`));
    expect(text).not.toContain(HASH);
    expect(text).not.toContain("params");
  });

  it("keeps a plain error's message and code", () => {
    const err = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:5432"), {
      code: "ECONNREFUSED",
    });
    expect(describeError(err)).toBe("[ECONNREFUSED] connect ECONNREFUSED 127.0.0.1:5432");
  });

  it("does not dump non-Error values", () => {
    expect(describeError({ password: HASH })).toBe("unknown error");
    expect(describeError(undefined)).toBe("unknown error");
  });
});

describe("logServerError", () => {
  afterEach(() => vi.restoreAllMocks());

  it("logs one sanitized line with its context, never the error object", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    logServerError("signIn", queryError());
    expect(spy).toHaveBeenCalledTimes(1);
    const args = spy.mock.calls[0];
    expect(args).toHaveLength(1);
    expect(typeof args[0]).toBe("string");
    expect(args[0]).toMatch(/^signIn: /);
    expect(args[0]).not.toContain(HASH);
  });
});
