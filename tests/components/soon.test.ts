import { describe, it, expect } from "vitest";
import { NAV_GROUPS, isSoonHref, soonPageVisible } from "@/components/shell/nav";
import type { PermissionHolder } from "@/lib/permissions";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";

const holder = (role: PermissionHolder["role"]): PermissionHolder => ({
  role,
  permissions: new Set(),
});

describe("soon page paths", () => {
  it("accepts exactly the non-built nav hrefs, not built pages or the password page", () => {
    const items = NAV_GROUPS.flatMap((g) => g.items);
    expect(items.filter((i) => !i.built).length).toBeGreaterThan(0);
    for (const i of items) expect(isSoonHref(i.href), i.href).toBe(!i.built);
    expect(isSoonHref("/admin/account/password")).toBe(false);
  });

  it("rejects unknown admin paths and the dashboard", () => {
    expect(isSoonHref("/admin/whatever")).toBe(false);
    expect(isSoonHref("/admin")).toBe(false);
  });

  it("shows a soon page only to someone who sees its item in the navigation", () => {
    expect(soonPageVisible(holder("owner"), "/admin/exams")).toBe(true);
    expect(soonPageVisible(holder("owner"), "/admin/payments")).toBe(false);
    expect(soonPageVisible(holder("manager"), "/admin/rooms")).toBe(false);
    expect(soonPageVisible(holder("manager"), "/admin/exams")).toBe(false);
    expect(soonPageVisible(holder("owner"), "/admin/nope")).toBe(false);
  });

  it("has the soon, placeholder and error texts in both dictionaries", () => {
    for (const d of [ar, en]) {
      expect(d.soon.title.length).toBeGreaterThan(0);
      expect(d.soon.body.length).toBeGreaterThan(0);
      expect(d.soon.changePassword.length).toBeGreaterThan(0);
      expect(d.placeholder.title).toContain("{name}");
      expect(d.client.error.retry.length).toBeGreaterThan(0);
      expect(d.client.fatal.retry.length).toBeGreaterThan(0);
    }
  });
});
