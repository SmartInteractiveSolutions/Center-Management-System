import { toWesternDigits } from "../digits";

/** The highest a full mark can be. */
export const MAX_SCORE_LIMIT = 1000;

/** A mark as typed (Arabic or Western digits, up to two decimals): a number, or null when it isn't one. */
export function parseScore(raw: string): number | null {
  const s = toWesternDigits(raw).trim().replace(/[,\u066B]/, ".");
  return /^\d{1,4}(\.\d{1,2})?$/.test(s) ? Number(s) : null;
}

export type Graded = { score: number | null; absent: boolean };

export type ExamStats = {
  /** Students with a score. */
  taken: number;
  absent: number;
  /** Neither a score nor absent yet. */
  missing: number;
  average: number | null;
  highest: number | null;
  lowest: number | null;
  /** Scores of at least half the full mark. */
  passed: number;
};

/** An exam's figures. Absent students and those not graded yet count in no average. */
export function examStats(rows: readonly Graded[], maxScore: number): ExamStats {
  const scores = rows.map((r) => r.score).filter((s): s is number => s !== null);
  const absent = rows.filter((r) => r.absent).length;
  const sum = scores.reduce((a, b) => a + b, 0);
  return {
    taken: scores.length,
    absent,
    missing: rows.length - scores.length - absent,
    average: scores.length ? sum / scores.length : null,
    highest: scores.length ? Math.max(...scores) : null,
    lowest: scores.length ? Math.min(...scores) : null,
    passed: scores.filter((s) => s * 2 >= maxScore).length,
  };
}

/** A score out of the full mark as a whole percentage. */
export const scorePercent = (score: number, maxScore: number): number => Math.round((score / maxScore) * 100);
