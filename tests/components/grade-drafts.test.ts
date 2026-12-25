import { describe, expect, it } from "vitest";
import { draftOf, pendingGrades, readDraft } from "@/components/exams/grade-drafts";

const row = (studentId: string, score: number | null = null, absent = false) => ({
  studentId, name: studentId, code: studentId, score, absent,
});
const rows = [row("a", 10), row("b"), row("c", null, true)];

describe("the grade sheet's drafts", () => {
  it("sends only rows that differ from what is saved", () => {
    const drafts = {
      a: { text: "10", absent: false }, // the same again
      b: { text: "7.5", absent: false },
      c: { text: "", absent: false }, // no longer absent
    };
    expect(pendingGrades(rows, {}, drafts, 20)).toEqual({
      entries: [
        { studentId: "b", score: 7.5, absent: false },
        { studentId: "c", score: null, absent: false },
      ],
      invalid: [],
    });
  });
  it("holds back a score above the full mark or that isn't a number", () => {
    const drafts = { a: { text: "21", absent: false }, b: { text: "x", absent: false } };
    expect(pendingGrades(rows, {}, drafts, 20)).toEqual({ entries: [], invalid: ["a", "b"] });
    expect(readDraft({ text: "20", absent: false }, 20)).toEqual({ score: 20, absent: false });
  });
  it("shows what was just saved until the page is fresh, and what is typed before either", () => {
    const saved = { b: { score: 5, absent: false } };
    expect(draftOf(rows[1], saved, {})).toEqual({ text: "5", absent: false });
    expect(draftOf(rows[1], saved, { b: { text: "6", absent: false } }).text).toBe("6");
    expect(pendingGrades(rows, saved, { b: { text: "5", absent: false } }, 20).entries).toEqual([]);
  });
});
