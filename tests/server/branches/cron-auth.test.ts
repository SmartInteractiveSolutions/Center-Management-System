import { describe, expect, it } from "vitest";
import { isCronAuthorized } from "@/server/branches/deletion";

const SECRET = "s3cret-value-123456";

describe("isCronAuthorized", () => {
  it("accepts the matching bearer token", () => {
    expect(isCronAuthorized(`Bearer ${SECRET}`, SECRET)).toBe(true);
  });
  it("rejects a wrong token, a different length, a missing header and a bare secret", () => {
    expect(isCronAuthorized("Bearer s3cret-value-123457", SECRET)).toBe(false);
    expect(isCronAuthorized("Bearer short", SECRET)).toBe(false);
    expect(isCronAuthorized(null, SECRET)).toBe(false);
    expect(isCronAuthorized(SECRET, SECRET)).toBe(false);
  });
  it("is false when the secret is unset or too short", () => {
    expect(isCronAuthorized("Bearer short", "short")).toBe(false);
    expect(isCronAuthorized("Bearer ", "")).toBe(false);
    expect(isCronAuthorized("Bearer undefined", undefined)).toBe(false);
  });
});
