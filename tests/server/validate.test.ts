import { describe, expect, it } from "vitest";
import { z } from "zod";
import { parseInput } from "@/server/validate";
import { ValidationError } from "@/lib/errors";

function fail(fn: () => unknown): ValidationError {
  try {
    fn();
  } catch (e) {
    return e as ValidationError;
  }
  throw new Error("expected a throw");
}

describe("parseInput", () => {
  it("returns parsed data", () => {
    expect(parseInput(z.object({ n: z.string() }), { n: "a" })).toEqual({ n: "a" });
  });
  it("keys field errors by path, using the message as the code", () => {
    const e = fail(() =>
      parseInput(z.object({ name: z.string().min(1, "required") }), { name: "" }),
    );
    expect(e.payload.code).toBe("invalid");
    expect(e.fieldErrors).toEqual({ name: { code: "required" } });
  });
  it("maps an unknown message to invalid", () => {
    const e = fail(() => parseInput(z.object({ n: z.string() }), { n: 5 }));
    expect(e.fieldErrors).toEqual({ n: { code: "invalid" } });
  });
  it("the first issue per field wins", () => {
    const e = fail(() =>
      parseInput(z.object({ n: z.string().min(3, "required").max(1, "tooLong") }), { n: "ab" }),
    );
    expect(e.fieldErrors?.n.code).toBe("required");
  });
  it("adds { max } to tooLong errors of fields listed in maxLengths", () => {
    const schema = z.object({
      name: z.string().max(5, "tooLong"),
      other: z.string().max(5, "tooLong"),
    });
    const e = fail(() =>
      parseInput(schema, { name: "abcdefg", other: "abcdefg" }, { maxLengths: { name: 5 } }),
    );
    expect(e.fieldErrors).toEqual({
      name: { code: "tooLong", params: { max: 5 } },
      other: { code: "tooLong" },
    });
  });
});
