import type { ActionResult } from "@/lib/action-result";
import { settledAction } from "@/lib/latest-request";
import { formatStudentCode, parseScannedCode } from "@/lib/student-code";
import type { SearchExact, StudentSearchResult } from "@/server/students/search";

// The timing of Ctrl+K's student search, kept apart from React so it can be tested: typing
// searches after a pause; Enter (a scanner's last key) asks at once and cancels the pending
// pause, so the Enter's own answer is never raced out by a second request.

export type SearchAnswer = { exact: SearchExact | null; results: StudentSearchResult[] };

/** What the list shows for the query `q`. */
export type Found = { q: string; exact: SearchExact | null; results: StudentSearchResult[]; failed: boolean };

/**
 * What Enter on a code, or a scan, leads to: `open` the student (`code` is the scanned code as
 * an ID, for the retired-card notice); `notFound`: a student ID, but no student of the branch
 * has it; `invalid`: not a student ID at all.
 */
export type CodeOutcome =
  | { kind: "open"; exact: SearchExact; code: string }
  | { kind: "notFound"; q: string }
  | { kind: "invalid"; q: string };

export const DEBOUNCE_MS = 200;

export function createSearchController({
  search,
  onFound,
  debounceMs = DEBOUNCE_MS,
}: {
  search: (q: string) => Promise<ActionResult<SearchAnswer>>;
  onFound: (found: Found) => void;
  debounceMs?: number;
}) {
  let active = false;
  let query = "";
  let answered: Found | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const clearTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };

  /** Asks the server; an answer is used only while the box still holds `q` and the dialog is open. */
  async function ask(q: string): Promise<Found | null> {
    const res = await settledAction(() => search(q));
    if (!active || query !== q) return null;
    const found: Found = res.ok
      ? { q, exact: res.data.exact, results: res.data.results, failed: false }
      : { q, exact: null, results: [], failed: true };
    answered = found;
    onFound(found);
    return found;
  }

  return {
    /** The dialog is open (also after React re-runs an effect). */
    activate() {
      active = true;
    },
    /** The dialog closed: nothing pending may navigate or set state. */
    dispose() {
      active = false;
      clearTimer();
    },
    isActive: () => active,
    /** The box now holds `q` (trimmed): search it after a pause. */
    type(q: string) {
      query = q;
      clearTimer();
      if (!q || (answered && answered.q === q && !answered.failed)) return;
      timer = setTimeout(() => {
        timer = null;
        void ask(q);
      }, debounceMs);
    },
    /**
     * Enter or a scan: look `q` up now. Returns the exact match, or null when there is none,
     * the lookup failed, the box changed meanwhile or the dialog closed.
     */
    async resolve(q: string): Promise<SearchExact | null> {
      query = q;
      clearTimer();
      const found = await ask(q);
      return found?.exact ?? null;
    },
    /**
     * Enter on a code, or a scan: `invalid` at once when `q` is not a student ID, else looks it
     * up now (as `resolve`). Null when the look-up failed (the list says so), the box changed
     * meanwhile or the dialog closed, so the caller says nothing.
     */
    async lookupCode(q: string): Promise<CodeOutcome | null> {
      const parsed = parseScannedCode(q);
      if (!parsed) return { kind: "invalid", q };
      query = q;
      clearTimer();
      const found = await ask(q);
      if (!found || found.failed) return null;
      return found.exact
        ? { kind: "open", exact: found.exact, code: formatStudentCode(parsed.prefix, parsed.number) }
        : { kind: "notFound", q };
    },
  };
}
