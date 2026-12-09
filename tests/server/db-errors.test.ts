import { beforeEach, describe, expect, it } from "vitest";
import { centers } from "@/db/schema";
import { pgErrorInfo, translateDbError } from "@/server/db-errors";
import { ValidationError } from "@/lib/errors";
import { createFixture, type Fixture } from "../helpers/fixtures";

let fx: Fixture;
beforeEach(async () => {
  fx = await createFixture();
});

async function duplicateCode(): Promise<unknown> {
  try {
    await fx.db.insert(centers).values({ name: "Dup", code: "miami", codePrefix: "ZZ" });
  } catch (e) {
    return e;
  }
  throw new Error("expected a unique violation");
}

describe("db errors", () => {
  it("reads the SQLSTATE and constraint from a real error", async () => {
    expect(pgErrorInfo(await duplicateCode())).toEqual({
      code: "23505",
      constraint: "centers_code_unique",
    });
  });
  it("maps a unique violation to a field error", async () => {
    const err = await duplicateCode();
    try {
      translateDbError(err, { centers_code_unique: { code: "codeTaken", field: "code" } });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ValidationError);
      expect((e as ValidationError).payload.code).toBe("codeTaken");
      expect((e as ValidationError).fieldErrors).toEqual({ code: { code: "codeTaken" } });
    }
  });
  it("rethrows a plain error unchanged", () => {
    const e = new Error("boom");
    expect(() => translateDbError(e, {})).toThrow(e);
  });
  it("rethrows an unmapped unique violation unchanged", async () => {
    const err = await duplicateCode();
    expect(() => translateDbError(err, {})).toThrow(err as Error);
  });
  for (const code of ["23503", "23001"]) {
    it(`maps ${code} to inUse`, () => {
      try {
        translateDbError({ cause: { code, constraint: "x" } }, {});
        expect.unreachable();
      } catch (e) {
        expect((e as ValidationError).payload.code).toBe("inUse");
      }
    });
    it(`maps ${code} through the map`, () => {
      try {
        translateDbError({ cause: { code, constraint: "x" } }, { x: { code: "roomInUse" } });
        expect.unreachable();
      } catch (e) {
        expect((e as ValidationError).payload.code).toBe("roomInUse");
      }
    });
  }
  it("stops walking causes after 5 levels", () => {
    let e: unknown = { code: "23505", constraint: "deep" };
    for (let i = 0; i < 6; i++) e = { cause: e };
    expect(pgErrorInfo(e)).toBeNull();
  });
});
