import { describe, expect, it } from "vitest";
import { examStats, parseScore, scorePercent } from "@/lib/exams/score";

describe("parseScore", () => {
  it("reads whole, half and quarter marks, in Arabic digits too", () => {
    expect(parseScore("18")).toBe(18);
    expect(parseScore(" 17.5 ")).toBe(17.5);
    expect(parseScore("17,25")).toBe(17.25);
    expect(parseScore("\u0661\u0667\u066B\u0665")).toBe(17.5);
    expect(parseScore("0")).toBe(0);
  });
  it("refuses anything else", () => {
    for (const bad of ["", "-1", "1.234", "abc", "1/2", "1e3", "12345", ".5", "5."]) expect(parseScore(bad), bad).toBeNull();
  });
});

describe("examStats", () => {
  it("leaves absent and ungraded students out of the average", () => {
    const rows = [
      { score: 20, absent: false },
      { score: 10, absent: false },
      { score: 9.5, absent: false },
      { score: null, absent: true },
      { score: null, absent: false },
    ];
    const s = examStats(rows, 20);
    expect(s).toMatchObject({ taken: 3, absent: 1, missing: 1, highest: 20, lowest: 9.5, passed: 2 });
    expect(s.average).toBeCloseTo(13.1667, 3);
  });
  it("counts a zero as a score, and has no average before the first", () => {
    expect(examStats([{ score: 0, absent: false }], 10)).toMatchObject({ taken: 1, average: 0, lowest: 0, passed: 0 });
    expect(examStats([{ score: null, absent: true }], 10)).toMatchObject({ average: null, highest: null, lowest: null });
    expect(scorePercent(17.5, 20)).toBe(88);
  });
});
