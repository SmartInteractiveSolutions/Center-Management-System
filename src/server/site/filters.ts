import type { SiteBranch } from "./types";

export type SiteFilters = { branch: SiteBranch | null; subjectId: string | null; levelId: string | null };

type Raw = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string | null {
  const v = Array.isArray(value) ? value[0] : value;
  return v ? v : null;
}

/**
 * Reads the website's filter query params. Anything unknown or mismatched is
 * ignored, never an error. `optionsFor` runs only when a branch matched.
 */
export function parseSiteFilters(
  raw: Raw,
  branches: SiteBranch[],
  optionsFor: (branch: SiteBranch) => { subjectIds: string[]; levelIds: string[] },
): SiteFilters {
  const code = first(raw.branch);
  const branch = code ? (branches.find((b) => b.code === code) ?? null) : null;
  if (!branch) return { branch: null, subjectId: null, levelId: null };

  const options = optionsFor(branch);
  const subject = first(raw.subject);
  const level = first(raw.level);
  return {
    branch,
    subjectId: subject && options.subjectIds.includes(subject) ? subject : null,
    levelId: level && options.levelIds.includes(level) ? level : null,
  };
}
