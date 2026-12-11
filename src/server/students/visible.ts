import { and, isNull, type SQL } from "drizzle-orm";
import { parents, students } from "@/db/schema";

// Which students and parents the app shows (spec §6, §10). A row with `cleanup_id` set is
// hidden by a new-term clean-up: invisible everywhere except the clean-up's own screens.
// A soft-deleted row (`deleted_at`) shows only behind a "deleted" filter.

/** A student that lists, search, rosters and counts show: not deleted, not hidden. */
export function visibleStudent(): SQL {
  return and(isNull(students.deletedAt), isNull(students.cleanupId))!;
}

/** A student not hidden by a clean-up, deleted or not: for lists that show deleted rows behind a filter. */
export function notHiddenStudent(): SQL {
  return isNull(students.cleanupId);
}

/** A parent not hidden by a clean-up, deleted or not: what a clean-up would hide (and the export holds). */
export function notHiddenParent(): SQL {
  return isNull(parents.cleanupId);
}

/** A parent that lists, lookups and the phone check see: not deleted, not hidden. */
export function visibleParent(): SQL {
  return and(isNull(parents.deletedAt), isNull(parents.cleanupId))!;
}
