import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { attendance, enrollments, groupPauses, groups } from "@/db/schema";
import type { AttendanceStatus } from "@/db/schema";
import { ForbiddenError } from "@/lib/errors";
import type { Actor } from "@/server/actor";
import type { CenterScope } from "@/server/scope";
import { todayBoard, type BoardGroup } from "@/server/attendance/board";
import { openSession } from "@/server/attendance/sessions";
import { createFixture, makeActor, makeGroup, makeStudent, type Fixture } from "../../helpers/fixtures";
import { testScope } from "../../helpers/scope";

// Saturday 19 December 2026, 15:10 in Cairo (UTC+2 in winter).
const NOW = new Date("2026-12-19T13:10:00Z");
const TODAY = "2026-12-19";

let fx: Fixture;
let owner: Actor;
let viewer: Actor;
let miami: CenterScope;
let all: CenterScope;

beforeAll(async () => {
  fx = await createFixture();
  owner = await makeActor(fx, { role: "owner", username: "owner1" });
  viewer = await makeActor(fx, { role: "staff", center: "miami", username: "mviewer", permissions: ["attendance.view"] });
  miami = await testScope(fx, fx.miamiId);
  all = await testScope(fx, "all");
});

async function failure(p: Promise<unknown>) {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).not.toBeNull();
  return err;
}

async function groupAt(weekdays: number[], startTime: string, endTime: string, opts: { active?: boolean } = {}) {
  const g = await makeGroup(fx, "miami", { active: opts.active });
  await fx.db.update(groups).set({ weekdays, startTime, endTime }).where(eq(groups.id, g.id));
  return g;
}

describe("todayBoard", () => {
  it("splits active groups into today (by start) and others, finds on now, pauses and session counts", async () => {
    const morningPaused = await groupAt([6], "10:00", "11:00");
    await fx.db
      .insert(groupPauses)
      .values({ centerId: fx.miamiId, groupId: morningPaused.id, fromMonth: "2026-11", toMonth: "2027-01" });
    const evening = await groupAt([6, 2], "18:00", "19:00");
    const now = await groupAt([6], "15:00", "16:00");
    const monday = await groupAt([1], "15:00", "16:00");
    const inactive = await groupAt([6], "15:00", "16:00", { active: false });

    // Three on the roster: present, late, absent by hand; one not marked; a guest.
    const roster = [];
    for (let i = 0; i < 4; i++) {
      const s = await makeStudent(fx, "miami");
      await fx.db.insert(enrollments).values({ centerId: fx.miamiId, groupId: now.id, studentId: s.id, startDate: "2026-12-01" });
      roster.push(s.id);
    }
    const guest = await makeStudent(fx, "miami");
    const { sessionId } = await openSession(fx.db, owner, miami, now.id, NOW);
    const marks: [string, AttendanceStatus, boolean][] = [
      [roster[0], "present", false],
      [roster[1], "late", false],
      [roster[2], "absent", false],
      [guest.id, "present", true],
    ];
    for (const [studentId, status, isGuest] of marks) {
      await fx.db
        .insert(attendance)
        .values({ centerId: fx.miamiId, sessionId, studentId, status, method: "manual", guest: isGuest });
    }

    const board = await todayBoard(fx.db, viewer, miami, NOW);
    expect(board.date).toBe(TODAY);
    const ids = (list: BoardGroup[]) => list.map((g) => g.groupId);
    expect(ids(board.today)).toEqual([morningPaused.id, now.id, evening.id]);
    expect(ids(board.others)).toEqual([monday.id]);
    expect([...ids(board.today), ...ids(board.others)]).not.toContain(inactive.id);
    expect(board.onNow?.groupId).toBe(now.id);

    const byId = new Map(board.today.map((g) => [g.groupId, g]));
    expect(byId.get(morningPaused.id)).toMatchObject({ pausedThisMonth: true, session: null });
    expect(byId.get(evening.id)).toMatchObject({ pausedThisMonth: false, session: null, startTime: "18:00", endTime: "19:00" });
    const current = byId.get(now.id)!;
    expect(current.roomName).toBeTruthy();
    expect(current.weekdays).toEqual([6]);
    expect(current.level.name).toBeTruthy();
    expect(current.session).toEqual({ id: sessionId, closed: false, present: 2, absent: 1, roster: 4 });
  });

  it("has no group on now outside every window", async () => {
    const late = new Date("2026-12-19T21:30:00Z"); // 23:30 Cairo, still Saturday
    const board = await todayBoard(fx.db, owner, miami, late);
    expect(board.date).toBe(TODAY);
    expect(board.onNow).toBeNull();
  });

  it("needs one branch and attendance.add or .view", async () => {
    const err = await failure(todayBoard(fx.db, owner, all, NOW));
    expect(err).toBeInstanceOf(ForbiddenError);
    expect((err as ForbiddenError).payload.code).toBe("chooseBranch");
    const nobody = await makeActor(fx, { role: "staff", center: "miami", username: "nobody1", permissions: ["groups.view"] });
    expect(await failure(todayBoard(fx.db, nobody, miami, NOW))).toBeInstanceOf(ForbiddenError);
  });
});
