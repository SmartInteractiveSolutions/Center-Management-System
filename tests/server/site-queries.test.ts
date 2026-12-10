import { beforeAll, describe, expect, it, vi } from "vitest";
import { deleteBranch } from "@/server/branches/deletion";
import { setBranchActive, updateBranch } from "@/server/branches/branches";
import { addGroupPause, createGroup, setGroupActive } from "@/server/setup/groups";
import { createLevel } from "@/server/setup/levels";
import { createRoom } from "@/server/setup/rooms";
import { createSubject } from "@/server/setup/subjects";
import { setTeacherPhoto } from "@/server/setup/teacher-photos";
import { createTeacher, setTeacherActive } from "@/server/setup/teachers";
import type { CenterScope } from "@/server/scope";
import { createFixture, type Fixture } from "../helpers/fixtures";
import { testScope } from "../helpers/scope";

vi.mock("server-only", () => ({}));

import { listSiteBranches, listSiteTeachers, listSiteTimetable, loadSitePhoto } from "@/server/site/queries";

let fx: Fixture;
let miami: CenterScope;
let seouf: CenterScope;
let ids: {
  level: string;
  level2: string;
  subject: string;
  subject2: string;
  room: string;
  shown: string;
  hiddenT: string;
  inactiveT: string;
  seoufTeacher: string;
};
let shownGroup: string;
let pausedGroup: string;

const png = () => Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const photo = () => {
  const b = png();
  return { bytes: b, size: b.byteLength };
};

beforeAll(async () => {
  fx = await createFixture();
  const dev = fx.developer;
  miami = await testScope(fx, fx.miamiId);
  seouf = await testScope(fx, fx.seoufId);

  await updateBranch(fx.db, dev, fx.miamiId, {
    name: "ميامي",
    nameEn: "Miami",
    address: "شارع ١",
    addressEn: "Street 1",
    phones: "01000000000",
    mapUrl: "https://maps.app.goo.gl/abc",
  });

  const level = (await createLevel(fx.db, dev, miami, { name: "الثاني", sortOrder: 2 })).id;
  const level2 = (await createLevel(fx.db, dev, miami, { name: "الأول", sortOrder: 1 })).id;
  const subject = (await createSubject(fx.db, dev, miami, { name: "رياضيات" })).id;
  const subject2 = (await createSubject(fx.db, dev, miami, { name: "علوم" })).id;
  const room = (await createRoom(fx.db, dev, miami, { name: "R1", capacity: 20 })).id;
  const shown = (
    await createTeacher(fx.db, dev, miami, {
      name: "ب معلم",
      phone: "01012345678",
      bio: "سطر",
      showOnWebsite: true,
      subjectIds: [subject, subject2],
    })
  ).id;
  const hiddenT = (await createTeacher(fx.db, dev, miami, { name: "مخفي", showOnWebsite: false, subjectIds: [] })).id;
  const inactiveT = (await createTeacher(fx.db, dev, miami, { name: "متوقف", showOnWebsite: true, subjectIds: [] })).id;

  const sLevel = (await createLevel(fx.db, dev, seouf, { name: "س", sortOrder: 1 })).id;
  const sSubject = (await createSubject(fx.db, dev, seouf, { name: "س مادة" })).id;
  const sRoom = (await createRoom(fx.db, dev, seouf, { name: "SR", capacity: 10 })).id;
  const seoufTeacher = (await createTeacher(fx.db, dev, seouf, { name: "سيف", showOnWebsite: true, subjectIds: [sSubject] })).id;
  await createGroup(fx.db, dev, seouf, {
    levelId: sLevel, subjectId: sSubject, teacherId: seoufTeacher, roomId: sRoom,
    weekdays: [6], startTime: "10:00", endTime: "11:00", monthlyFee: "100", showOnWebsite: true,
  });

  const base = { levelId: level, subjectId: subject, teacherId: shown, roomId: room, weekdays: [6, 1], startTime: "16:00", endTime: "17:00", monthlyFee: "50" };
  shownGroup = (await createGroup(fx.db, dev, miami, { ...base, showOnWebsite: true })).id;
  await createGroup(fx.db, dev, miami, { ...base, levelId: level2, subjectId: subject2, startTime: "12:00", endTime: "13:00", showOnWebsite: true });
  await createGroup(fx.db, dev, miami, { ...base, startTime: "18:00", endTime: "19:00", showOnWebsite: false });
  const inactiveGroup = (await createGroup(fx.db, dev, miami, { ...base, startTime: "19:00", endTime: "20:00", showOnWebsite: true })).id;
  await setGroupActive(fx.db, dev, miami, inactiveGroup, false);
  await createGroup(fx.db, dev, miami, { ...base, teacherId: hiddenT, startTime: "20:00", endTime: "21:00", showOnWebsite: true });
  await createGroup(fx.db, dev, miami, { ...base, teacherId: inactiveT, startTime: "22:00", endTime: "23:00", showOnWebsite: true });
  await setTeacherActive(fx.db, dev, miami, inactiveT, false);
  pausedGroup = (await createGroup(fx.db, dev, miami, { ...base, startTime: "21:00", endTime: "22:00", showOnWebsite: true })).id;
  await addGroupPause(fx.db, dev, miami, pausedGroup, { fromMonth: "2027-01", toMonth: "2027-02" });

  ids = { level, level2, subject, subject2, room, shown, hiddenT, inactiveT, seoufTeacher };
});

describe("listSiteTeachers and loadSitePhoto before any photo", () => {
  it("photoVersion is null before a photo exists, and loadSitePhoto is null", async () => {
    const t = (await listSiteTeachers(fx.db)).find((x) => x.id === ids.shown);
    expect(t?.photoVersion).toBeNull();
    expect(await loadSitePhoto(fx.db, ids.shown)).toBeNull();
  });
});

describe("listSiteTeachers", () => {
  it("returns only visible, active teachers with exact keys and subjects", async () => {
    await setTeacherPhoto(fx.db, fx.developer, miami, ids.shown, photo());
    const list = await listSiteTeachers(fx.db);
    expect(list.map((t) => t.id).sort()).toEqual([ids.shown, ids.seoufTeacher].sort());
    const t = list.find((x) => x.id === ids.shown)!;
    expect(Object.keys(t).sort()).toEqual(["bio", "bioEn", "branchId", "id", "name", "nameEn", "photoVersion", "subjects"]);
    expect(t.subjects.map((s) => s.name).sort()).toEqual(["رياضيات", "علوم"]);
    expect(typeof t.photoVersion).toBe("number");
    expect(t.branchId).toBe(fx.miamiId);
  });

  it("orders by name", async () => {
    const names = (await listSiteTeachers(fx.db)).map((t) => t.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
  });
});

describe("loadSitePhoto", () => {
  it("returns bytes for a visible teacher", async () => {
    const p = await loadSitePhoto(fx.db, ids.shown);
    expect(p?.contentType).toBe("image/png");
    expect(p?.bytes.byteLength).toBe(png().byteLength);
  });

  it("is null for hidden, inactive, malformed and photo-less teachers", async () => {
    await setTeacherPhoto(fx.db, fx.developer, miami, ids.hiddenT, photo());
    await setTeacherPhoto(fx.db, fx.developer, miami, ids.inactiveT, photo());
    expect(await loadSitePhoto(fx.db, ids.hiddenT)).toBeNull();
    expect(await loadSitePhoto(fx.db, ids.inactiveT)).toBeNull();
    expect(await loadSitePhoto(fx.db, "x")).toBeNull();
    expect(await loadSitePhoto(fx.db, ids.seoufTeacher)).toBeNull(); // no photo
  });
});

describe("listSiteTimetable", () => {
  const dec = new Date("2026-12-15T10:00:00Z");

  it("returns only visible, active groups with exact keys, ordered", async () => {
    const rows = await listSiteTimetable(fx.db, fx.miamiId, dec);
    // shown (16:00, level 2), level2 group (12:00, level 1), hidden-teacher group (20:00), paused (21:00, present in Dec)
    expect(rows.map((r) => r.startTime)).toEqual(["12:00", "16:00", "20:00", "21:00", "22:00"]);
    expect(Object.keys(rows[0]).sort()).toEqual(["endTime", "id", "level", "startTime", "subject", "teacher", "weekdays"]);
    expect(rows[0].level.sortOrder).toBe(1);
    expect(rows.find((r) => r.id === shownGroup)?.teacher?.name).toBe("ب معلم");
    expect(rows.find((r) => r.id === shownGroup)?.weekdays.sort()).toEqual([1, 6]);
  });

  it("gives teacher null when the teacher switch is off", async () => {
    const rows = await listSiteTimetable(fx.db, fx.miamiId, dec);
    expect(rows.find((r) => r.startTime === "20:00")?.teacher).toBeNull();
  });

  it("gives teacher null when the teacher is shown but inactive", async () => {
    const rows = await listSiteTimetable(fx.db, fx.miamiId, dec);
    expect(rows.find((r) => r.startTime === "22:00")?.teacher).toBeNull();
  });

  it("drops a group paused for the current month only", async () => {
    const jan = await listSiteTimetable(fx.db, fx.miamiId, new Date("2027-01-15T10:00:00Z"));
    expect(jan.some((r) => r.id === pausedGroup)).toBe(false);
    const inDec = await listSiteTimetable(fx.db, fx.miamiId, new Date("2026-12-15T10:00:00Z"));
    expect(inDec.some((r) => r.id === pausedGroup)).toBe(true);
  });

  it("never shows another branch's groups", async () => {
    const rows = await listSiteTimetable(fx.db, fx.miamiId, dec);
    expect(rows.every((r) => [ids.level, ids.level2].includes(r.level.id))).toBe(true);
    expect(rows.some((r) => r.startTime === "10:00")).toBe(false);
    const s = await listSiteTimetable(fx.db, fx.seoufId, dec);
    expect(s.map((r) => r.startTime)).toEqual(["10:00"]);
  });

  it("returns [] for a malformed or unknown id", async () => {
    expect(await listSiteTimetable(fx.db, "x", dec)).toEqual([]);
    expect(await listSiteTimetable(fx.db, "00000000-0000-4000-8000-000000000000", dec)).toEqual([]);
  });
});

describe("listSiteBranches and branch visibility (runs last: it mutates branches)", () => {
  it("lists both branches with exactly the public keys (the phones show on the links page)", async () => {
    const list = await listSiteBranches(fx.db);
    expect(list.map((b) => b.code).sort()).toEqual(["miami", "seouf"]);
    expect(Object.keys(list[0]).sort()).toEqual(["address", "addressEn", "code", "id", "mapUrl", "name", "nameEn", "phones"]);
    expect(list.find((b) => b.code === "miami")?.mapUrl).toBe("https://maps.app.goo.gl/abc");
  });

  it("drops an inactive branch, with its teachers, photos and timetable", async () => {
    await setBranchActive(fx.db, fx.developer, fx.miamiId, false);
    expect((await listSiteBranches(fx.db)).map((b) => b.code)).toEqual(["seouf"]);
    expect((await listSiteTeachers(fx.db)).map((t) => t.id)).toEqual([ids.seoufTeacher]);
    expect(await loadSitePhoto(fx.db, ids.shown)).toBeNull();
    expect(await listSiteTimetable(fx.db, fx.miamiId)).toEqual([]);
    await setBranchActive(fx.db, fx.developer, fx.miamiId, true);
    expect(await loadSitePhoto(fx.db, ids.shown)).not.toBeNull();
  });

  it("drops a deleted branch", async () => {
    await setTeacherPhoto(fx.db, fx.developer, seouf, ids.seoufTeacher, photo());
    expect(await loadSitePhoto(fx.db, ids.seoufTeacher)).not.toBeNull();
    await deleteBranch(fx.db, fx.developer, fx.seoufId, { confirmName: (await fx.db.query.centers.findFirst({ where: (c, { eq }) => eq(c.id, fx.seoufId) }))!.name });
    expect((await listSiteBranches(fx.db)).map((b) => b.code)).toEqual(["miami"]);
    expect(await listSiteTimetable(fx.db, fx.seoufId)).toEqual([]);
    expect(await loadSitePhoto(fx.db, ids.seoufTeacher)).toBeNull();
    expect((await listSiteTeachers(fx.db)).some((t) => t.id === ids.seoufTeacher)).toBe(false);
  });
});
