import { formatStudentCode, parseScannedCode } from "./student-code";

/**
 * The `?retired=` code of the profile URL, when it really is one of this student's retired
 * cards (any accepted form of the code); otherwise undefined, so a made-up URL shows nothing.
 */
export function retiredCardCode(
  cards: readonly { code: string; status: string }[],
  param: string | string[] | undefined,
): string | undefined {
  const raw = Array.isArray(param) ? param[0] : param;
  const parsed = raw ? parseScannedCode(raw) : null;
  if (!parsed) return undefined;
  const code = formatStudentCode(parsed.prefix, parsed.number);
  return cards.some((c) => c.code === code && c.status === "retired") ? code : undefined;
}
