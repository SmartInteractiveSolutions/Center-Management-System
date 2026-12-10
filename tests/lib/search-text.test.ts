import { describe, expect, it } from "vitest";
import { normalizeForSearch as fromPageSearch } from "@/components/shell/page-search";
import { FOLD_FROM, FOLD_TO, normalizeForSearch } from "@/lib/search-text";

describe("search-text", () => {
  it("is the fold the page search re-exports", () => {
    expect(fromPageSearch).toBe(normalizeForSearch);
  });

  it("folds each FOLD_FROM character to the FOLD_TO one at the same place (the SQL translate pairs)", () => {
    expect(FOLD_FROM).toHaveLength(FOLD_TO.length);
    expect(normalizeForSearch(FOLD_FROM)).toBe(FOLD_TO);
    expect(normalizeForSearch("أسماء فاطمة")).toBe("اسماء فاطمه");
  });
});
