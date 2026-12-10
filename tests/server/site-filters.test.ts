import { describe, expect, it } from "vitest";
import { parseSiteFilters } from "@/server/site/filters";
import type { SiteBranch } from "@/server/site/types";

const branch = (code: string): SiteBranch => ({
  id: `id-${code}`,
  code,
  name: code,
  nameEn: null,
  address: null,
  addressEn: null,
  mapUrl: null,
  phones: null,
});
const branches = [branch("miami"), branch("seouf")];
const optionsFor = (b: SiteBranch) =>
  b.code === "miami"
    ? { subjectIds: ["s1", "s2"], levelIds: ["l1"] }
    : { subjectIds: ["s9"], levelIds: ["l9"] };

describe("parseSiteFilters", () => {
  it("keeps a valid branch, subject and level", () => {
    const f = parseSiteFilters({ branch: "miami", subject: "s1", level: "l1" }, branches, optionsFor);
    expect(f).toEqual({ branch: branches[0], subjectId: "s1", levelId: "l1" });
  });
  it("ignores an unknown branch", () => {
    expect(parseSiteFilters({ branch: "nope", subject: "s1", level: "l1" }, branches, optionsFor)).toEqual({
      branch: null,
      subjectId: null,
      levelId: null,
    });
  });
  it("drops a subject from another branch", () => {
    expect(parseSiteFilters({ branch: "miami", subject: "s9" }, branches, optionsFor).subjectId).toBeNull();
  });
  it("drops a garbage level", () => {
    expect(parseSiteFilters({ branch: "miami", level: "garbage" }, branches, optionsFor).levelId).toBeNull();
  });
  it("uses the first value of a repeated param", () => {
    expect(parseSiteFilters({ branch: ["miami", "seouf"] }, branches, optionsFor).branch).toBe(branches[0]);
  });
  it("drops a subject when there is no branch", () => {
    const f = parseSiteFilters({ subject: "s1", level: "l1" }, branches, optionsFor);
    expect(f).toEqual({ branch: null, subjectId: null, levelId: null });
  });
  it("returns all null for empty input", () => {
    expect(parseSiteFilters({}, branches, optionsFor)).toEqual({ branch: null, subjectId: null, levelId: null });
  });
  it("does not call optionsFor without a matching branch", () => {
    let calls = 0;
    parseSiteFilters({ branch: "nope" }, branches, (b) => {
      calls++;
      return optionsFor(b);
    });
    expect(calls).toBe(0);
  });
});
