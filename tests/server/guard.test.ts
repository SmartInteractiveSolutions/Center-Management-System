import { beforeEach, describe, expect, it, vi } from "vitest";

const revalidatePath = vi.fn();
const rethrow = vi.fn();
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: (...a: unknown[]) => revalidatePath(...a) }));
vi.mock("next/navigation", () => ({
  unstable_rethrow: (e: unknown) => rethrow(e),
  redirect: vi.fn(),
}));
const getActor = vi.fn();
const getCenterScope = vi.fn();
const requireArea = vi.fn();
vi.mock("@/server/session", () => ({
  getActor: () => getActor(),
  getCenterScope: (a: unknown) => getCenterScope(a),
  requireArea: (a: unknown) => requireArea(a),
}));

import { authorize, guardPage, loadOrNull, parseId, parseUserId, runAction, runQuery } from "@/server/guard";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";

beforeEach(() => {
  vi.clearAllMocks();
  rethrow.mockImplementation(() => {});
});

const staff = (perms: string[] = []) => ({
  role: "staff",
  permissions: new Set(perms),
  userId: "u",
});

describe("runAction", () => {
  it("returns data and revalidates the admin layout", async () => {
    expect(await runAction(async () => 5)).toEqual({ ok: true, data: 5 });
    expect(revalidatePath).toHaveBeenCalledWith("/[lang]/(admin)/admin", "layout");
  });
  it("returns an AppError's payload and field errors", async () => {
    expect(
      await runAction(async () => {
        throw new ValidationError("pickWeekday");
      }),
    ).toEqual({ ok: false, error: { code: "pickWeekday" }, fieldErrors: undefined });
    const r = await runAction(async () => {
      throw new ValidationError("invalid", { a: { code: "required" } });
    });
    expect(r).toEqual({ ok: false, error: { code: "invalid" }, fieldErrors: { a: { code: "required" } } });
    expect(revalidatePath).not.toHaveBeenCalled();
  });
  it("hides unknown errors", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await runAction(async () => {
      throw new Error("secret sql");
    });
    expect(r).toEqual({ ok: false, error: { code: "unknown" } });
    expect(JSON.stringify(r)).not.toContain("secret");
    spy.mockRestore();
  });
  it("calls unstable_rethrow first and lets it rethrow", async () => {
    const internal = new Error("NEXT_REDIRECT");
    rethrow.mockImplementation((e) => {
      throw e;
    });
    await expect(
      runAction(async () => {
        throw internal;
      }),
    ).rejects.toBe(internal);
  });
});

describe("runQuery", () => {
  it("returns data and never revalidates the admin layout", async () => {
    expect(await runQuery(async () => ({ kind: "blank" }))).toEqual({ ok: true, data: { kind: "blank" } });
    expect(revalidatePath).not.toHaveBeenCalled();
  });
  it("maps errors like runAction: coded payloads, hidden unknowns, rethrown internals", async () => {
    const coded = await runQuery(async () => {
      throw new ValidationError("invalid", { a: { code: "required" } });
    });
    expect(coded).toEqual({ ok: false, error: { code: "invalid" }, fieldErrors: { a: { code: "required" } } });
    expect(
      await runQuery(async () => {
        throw new NotFoundError();
      }),
    ).toEqual({ ok: false, error: { code: "notFound" }, fieldErrors: undefined });

    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const hidden = await runQuery(async () => {
      throw new Error("secret sql");
    });
    expect(hidden).toEqual({ ok: false, error: { code: "unknown" } });
    expect(JSON.stringify(hidden)).not.toContain("secret");
    spy.mockRestore();

    const internal = new Error("NEXT_REDIRECT");
    rethrow.mockImplementation((e) => {
      throw e;
    });
    await expect(
      runQuery(async () => {
        throw internal;
      }),
    ).rejects.toBe(internal);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe("authorize", () => {
  it("refuses no actor", async () => {
    getActor.mockResolvedValue(null);
    await expect(authorize()).rejects.toBeInstanceOf(ForbiddenError);
  });
  it("refuses a student", async () => {
    getActor.mockResolvedValue({ role: "student", permissions: new Set() });
    await expect(authorize()).rejects.toBeInstanceOf(ForbiddenError);
  });
  it("refuses a missing permission and accepts a held one", async () => {
    getActor.mockResolvedValue(staff());
    await expect(authorize("groups.view")).rejects.toBeInstanceOf(ForbiddenError);
    getActor.mockResolvedValue(staff(["groups.view"]));
    getCenterScope.mockResolvedValue("scope");
    await expect(authorize("groups.view")).resolves.toMatchObject({ scope: "scope" });
  });
  it("accepts a predicate", async () => {
    getActor.mockResolvedValue(staff());
    await expect(authorize(() => false)).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("guardPage", () => {
  it("returns null when the requirement fails", async () => {
    requireArea.mockResolvedValue(staff());
    expect(await guardPage("groups.view")).toBeNull();
    expect(requireArea).toHaveBeenCalledWith("admin");
  });
  it("returns actor and scope when allowed", async () => {
    const a = staff(["groups.view"]);
    requireArea.mockResolvedValue(a);
    getCenterScope.mockResolvedValue("scope");
    expect(await guardPage("groups.view")).toEqual({ actor: a, scope: "scope" });
  });
});

describe("parseUserId", () => {
  it("accepts Better Auth ids (32 alphanumerics) and rejects anything else as not found", () => {
    const id = "59ukc0hv3IZz3UHBuGYjPvFVrCdEFn60";
    expect(parseUserId(id)).toBe(id);
    expect(parseUserId("a".repeat(128))).toHaveLength(128);
    for (const bad of ["../x", "", "a".repeat(129), "has space", "a/b", undefined, 42, null]) {
      expect(() => parseUserId(bad)).toThrow(NotFoundError);
    }
  });
});

describe("parseId / loadOrNull", () => {
  it("accepts a uuid and rejects the rest as not found", () => {
    const id = "6f1c2b0e-8d5a-4a53-9c1e-3b2d7e9f0a11";
    expect(parseId(id)).toBe(id);
    expect(() => parseId("nope")).toThrow(NotFoundError);
    expect(() => parseId(undefined)).toThrow(NotFoundError);
  });
  it("loadOrNull maps NotFoundError to null and rethrows others", async () => {
    expect(await loadOrNull(async () => 1)).toBe(1);
    expect(
      await loadOrNull(async () => {
        throw new NotFoundError();
      }),
    ).toBeNull();
    await expect(
      loadOrNull(async () => {
        throw new Error("x");
      }),
    ).rejects.toThrow("x");
  });
});
