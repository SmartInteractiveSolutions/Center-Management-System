import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  revalidateTag: vi.fn(),
  createTeacher: vi.fn(),
  updateTeacher: vi.fn(),
  setTeacherPhoto: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: h.revalidateTag,
  cacheLife: vi.fn(),
  cacheTag: vi.fn(),
}));
vi.mock("next/navigation", () => ({ unstable_rethrow: () => {} }));
vi.mock("@/db/client", () => ({ db: {} }));
vi.mock("@/server/log", () => ({ logServerError: vi.fn() }));
// The real guard runs; only the session lookups are replaced.
vi.mock("@/server/session", () => ({
  getActor: async () => ({ role: "owner", permissions: [] }),
  getCenterScope: async () => "all",
  requireArea: async () => ({}),
}));
vi.mock("@/server/setup/teachers", () => ({
  createTeacher: h.createTeacher,
  updateTeacher: h.updateTeacher,
  deleteTeacher: vi.fn(),
  setTeacherActive: vi.fn(),
}));
vi.mock("@/server/setup/teacher-photos", () => ({
  checkTeacherPhoto: vi.fn(),
  removeTeacherPhoto: vi.fn(),
  setTeacherPhoto: h.setTeacherPhoto,
}));

import { createTeacherAction, updateTeacherAction } from "@/app/[lang]/(admin)/admin/teachers/actions";

const ID = "6f1c2f0e-8c7b-4b0e-9a55-1d2b3c4d5e6f";

function formWithPhoto(): FormData {
  const f = new FormData();
  f.append("name", "Ahmed");
  f.append("photo", new File([new Uint8Array([1, 2, 3])], "p.png", { type: "image/png" }));
  return f;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.createTeacher.mockResolvedValue({ id: ID });
  h.updateTeacher.mockResolvedValue(undefined);
  h.setTeacherPhoto.mockResolvedValue(undefined);
});

describe("teacher save refreshes the public site", () => {
  it("create: stores the photo inside createTeacher, and refreshes once", async () => {
    const res = await createTeacherAction(null, formWithPhoto());
    expect(res.ok).toBe(true);
    expect(h.createTeacher).toHaveBeenCalledTimes(1);
    const photo = h.createTeacher.mock.calls[0][4];
    expect(Array.from(photo.bytes)).toEqual([1, 2, 3]);
    expect(h.setTeacherPhoto).not.toHaveBeenCalled();
    expect(h.revalidateTag).toHaveBeenCalledTimes(1);
  });

  it("create: a photo failure rolls back the whole create, so nothing is refreshed", async () => {
    h.createTeacher.mockRejectedValue(new Error("photo failed"));
    const res = await createTeacherAction(null, formWithPhoto());
    expect(res.ok).toBe(false);
    expect(h.setTeacherPhoto).not.toHaveBeenCalled();
    expect(h.revalidateTag).not.toHaveBeenCalled();
  });

  it("update: refreshes even when the photo step fails after the row was written", async () => {
    h.setTeacherPhoto.mockRejectedValue(new Error("photo failed"));
    const res = await updateTeacherAction(ID, null, formWithPhoto());
    expect(res.ok).toBe(false);
    expect(h.revalidateTag).toHaveBeenCalledTimes(1);
  });

  it("does not refresh when the row write itself fails", async () => {
    h.createTeacher.mockRejectedValue(new Error("db down"));
    h.updateTeacher.mockRejectedValue(new Error("db down"));
    await createTeacherAction(null, formWithPhoto());
    await updateTeacherAction(ID, null, formWithPhoto());
    expect(h.revalidateTag).not.toHaveBeenCalled();
  });

  it("refreshes once on a plain successful save", async () => {
    const res = await updateTeacherAction(ID, null, formWithPhoto());
    expect(res.ok).toBe(true);
    expect(h.revalidateTag).toHaveBeenCalledTimes(1);
  });
});
