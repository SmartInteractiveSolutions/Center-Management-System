import { parseScore } from "@/lib/exams/score";
import type { GradeEntry, GradeRow } from "@/server/exams/exams";

// What is typed on the grade sheet, kept apart from what is saved: only rows that differ are
// sent, so a save never writes over a result someone else entered meanwhile.

export type Draft = { text: string; absent: boolean };
export type Drafts = Readonly<Record<string, Draft>>;
export type Saved = Readonly<Record<string, { score: number | null; absent: boolean }>>;

type Result = { score: number | null; absent: boolean };

/** What the sheet shows for a row: what is being typed, else what is saved. */
export function draftOf(row: GradeRow, saved: Saved, drafts: Drafts): Draft {
  const typed = drafts[row.studentId];
  if (typed) return typed;
  const s: Result = saved[row.studentId] ?? row;
  return { text: s.score === null ? "" : String(s.score), absent: s.absent };
}

/** A draft as a result; null when the score isn't a number from 0 to the full mark. */
export function readDraft(d: Draft, maxScore: number): Result | null {
  if (d.absent) return { score: null, absent: true };
  if (!d.text.trim()) return { score: null, absent: false };
  const score = parseScore(d.text);
  return score === null || score > maxScore ? null : { score, absent: false };
}

/** The rows to send, and those whose score can't be read. */
export function pendingGrades(
  rows: readonly GradeRow[],
  saved: Saved,
  drafts: Drafts,
  maxScore: number,
): { entries: GradeEntry[]; invalid: string[] } {
  const entries: GradeEntry[] = [];
  const invalid: string[] = [];
  for (const row of rows) {
    const typed = drafts[row.studentId];
    if (!typed) continue;
    const now = readDraft(typed, maxScore);
    if (!now) {
      invalid.push(row.studentId);
      continue;
    }
    const was: Result = saved[row.studentId] ?? row;
    if (now.score !== was.score || now.absent !== was.absent) entries.push({ studentId: row.studentId, ...now });
  }
  return { entries, invalid };
}
