import { describe, it, expect } from "vitest";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { NAV_GROUPS } from "@/components/shell/nav";
import { ACCESS_TABLE } from "@/lib/permissions";

const ADMIN_DIR = join(process.cwd(), "src", "app", "[lang]", "(admin)", "admin");

describe("close-out", () => {
  it("the «صلاحيات» access table marks students and parents as built and no nav item points to a missing page", () => {
    const built = (area: string) => ACCESS_TABLE.find((r) => r.area === area)?.built;
    expect(built("students")).toBe(true);
    expect(built("parents")).toBe(true);
    expect(built("campaigns")).toBe(true);
    expect(built("attendance")).toBe(true);
    expect(built("payments")).toBe(true);
    expect(
      ACCESS_TABLE.filter((r) => !r.built).map((r) => r.area).sort(),
    ).toEqual(["activityLog", "attendanceReports", "exams", "financialReports"]);

    for (const item of NAV_GROUPS.flatMap((g) => g.items)) {
      const page = join(ADMIN_DIR, ...item.href.replace(/^\/admin\/?/, "").split("/").filter(Boolean), "page.tsx");
      if (item.built) expect(existsSync(page), `${item.key} -> ${page}`).toBe(true);
    }
  });
});
