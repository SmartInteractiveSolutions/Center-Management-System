import { describe, expect, it } from "vitest";
import { AppError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";

describe("coded errors", () => {
  it("ForbiddenError defaults to the forbidden code", () => {
    const e = new ForbiddenError();
    expect(e.payload).toEqual({ code: "forbidden" });
    expect(e.message).toBe("forbidden");
    expect(e).toBeInstanceOf(AppError);
  });
  it("ForbiddenError takes a code", () => {
    expect(new ForbiddenError("chooseBranch").payload).toEqual({ code: "chooseBranch" });
  });
  it("NotFoundError is the notFound code", () => {
    expect(new NotFoundError().payload).toEqual({ code: "notFound" });
  });
  it("ValidationError carries field errors", () => {
    const e = new ValidationError("invalid", { name: { code: "required" } });
    expect(e.payload).toEqual({ code: "invalid" });
    expect(e.fieldErrors?.name.code).toBe("required");
  });
  it("ValidationError accepts a payload with params", () => {
    const e = new ValidationError({ code: "tooLong", params: { max: 80 } });
    expect(e.payload.params).toEqual({ max: 80 });
  });
});
