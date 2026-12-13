import { eq, isNull, or } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import {
  activityLog,
  campaignRecipients,
  campaigns,
  centers,
  codePrefixes,
  enrollments,
  groupPauses,
  groups,
  levels,
  parents,
  permissionSets,
  rooms,
  session,
  students,
  subjects,
  teachers,
  termCleanups,
  user,
} from "@/db/schema";
import { ForbiddenError, ValidationError } from "@/lib/errors";
import { loadActor, type Actor } from "@/server/actor";
import { createBranch } from "@/server/branches/branches";
import {
  deleteBranch,
  listDeletedBranches,
  purgeDeletedBranches,
  restoreBranch,
} from "@/server/branches/deletion";
import { BRANCH_TABLES } from "@/server/branches/registry";
import { centerFilter, resolveCenterScope } from "@/server/scope";
import {
  createFixture,
  makeActor,
  makeBatch,
  makeParent,
  makePermissionSet,
  makeStudent,
  type Fixture,
} from "../../helpers/fixtures";

let fx: Fixture;
let owner: Actor;
let manager: Actor;
let staffA: Actor;
let staffB: Actor;

async function seedBranchData(centerId: string, tag: string) {
  const [level] = await fx.db.insert(levels).values({ centerId, name: `L-${tag}` }).returning();
  const [subject] = await fx.db.insert(subjects).values({ centerId, name: `S-${tag}` }).returning();
  const [room] = await fx.db.insert(rooms).values({ centerId, name: `R-${tag}`, capacity: 20 }).returning();
  const [teacher] = await fx.db.insert(teachers).values({ centerId, name: `T-${tag}` }).returning();
  const [group] = await fx.db
    .insert(groups)
    .values({
      centerId,
      levelId: level.id,
      subjectId: subject.id,
      teacherId: teacher.id,
      roomId: room.id,
      weekdays: [1, 3],
      startTime: "16:00",
      endTime: "17:30",
      monthlyFee: 60000,
    })
    .returning();
  await fx.db.insert(groupPauses).values({ centerId, groupId: group.id, fromMonth: "2026-01", toMonth: "2026-02" });
}

beforeEach(async () => {
  fx = await createFixture();
  owner = await makeActor(fx, { role: "owner", username: "owner1" });
  manager = await makeActor(fx, { role: "manager", center: "miami", username: "mmanager" });
  staffA = await makeActor(fx, { role: "staff", center: "miami", username: "staffa" });
  staffB = await makeActor(fx, { role: "staff", center: "miami", username: "staffb" });
  await seedBranchData(fx.miamiId, "m");
  await seedBranchData(fx.seoufId, "s");
});

async function signIn(username: string) {
  await fx.auth.api.signInUsername({ body: { username, password: "secret123" } });
}

async function miamiRowCount() {
  let n = 0;
  for (const t of BRANCH_TABLES) {
    n += (await fx.db.select().from(t.table).where(eq(t.centerColumn, fx.miamiId))).length;
  }
  n += (await fx.db.select().from(user).where(eq(user.centerId, fx.miamiId))).length;
  return n;
}

describe("deleteBranch", () => {
  it("forbids a manager", async () => {
    await expect(deleteBranch(fx.db, manager, fx.miamiId, { confirmName: "ميامي" })).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("needs the exact name (trimmed)", async () => {
    const err = await deleteBranch(fx.db, owner, fx.miamiId, { confirmName: "ميامى" }).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as ValidationError).fieldErrors?.confirmName).toEqual({ code: "confirmName" });
    await deleteBranch(fx.db, owner, fx.miamiId, { confirmName: "ميامي " });
    const [row] = await fx.db.select().from(centers).where(eq(centers.id, fx.miamiId));
    expect(row.deletedAt).not.toBeNull();
    expect(row.deletedBy).toBe(owner.userId);
    expect(row.purgeAfter!.getTime() - row.deletedAt!.getTime()).toBe(7 * 24 * 60 * 60 * 1000);
  });

  it("hides the branch, signs its users out and logs the counts", async () => {
    await signIn("staffa");
    expect((await fx.db.select().from(session).where(eq(session.userId, staffA.userId))).length).toBeGreaterThan(0);
    await deleteBranch(fx.db, owner, fx.miamiId, { confirmName: "ميامي" });

    expect(await fx.db.select().from(session).where(eq(session.userId, staffA.userId))).toHaveLength(0);
    expect(await loadActor(fx.db, staffA.userId)).toBeNull();
    const scope = await resolveCenterScope(fx.db, owner, fx.miamiId);
    expect(scope.kind).toBe("all");
    expect(scope.kind === "all" ? scope.centerIds : []).not.toContain(fx.miamiId);
    await expect(
      createBranch(fx.db, owner, { name: "x", code: "miami", codePrefix: "ZZ" }),
    ).rejects.toMatchObject({ fieldErrors: { code: { code: "codeTaken" } } });

    const [log] = await fx.db.select().from(activityLog).where(eq(activityLog.action, "branch.delete"));
    const details = log.details as { counts: Record<string, number>; name: string };
    expect(details.name).toBe("ميامي");
    expect(details.counts.groups).toBe(1);
    expect(details.counts.staffAccounts).toBe(3);
    expect(await listDeletedBranches(fx.db, owner)).toMatchObject([{ id: fx.miamiId, name: "ميامي" }]);
  });

  it("is a not-found for an already deleted branch", async () => {
    await deleteBranch(fx.db, owner, fx.miamiId, { confirmName: "ميامي" });
    await expect(deleteBranch(fx.db, owner, fx.miamiId, { confirmName: "ميامي" })).rejects.toMatchObject({
      payload: { code: "notFound" },
    });
  });
});

describe("deleteBranch and campaigns", () => {
  async function campaign(centerId: string, status: "draft" | "sending" | "paused" | "done", mobile: string) {
    const [c] = await fx.db
      .insert(campaigns)
      .values({ centerId, name: `C-${status}`, message: "أهلاً", status })
      .returning({ id: campaigns.id });
    await fx.db.insert(campaignRecipients).values({ campaignId: c.id, centerId, mobile, position: 0 });
    return c.id;
  }
  const row = async (id: string) => (await fx.db.select().from(campaigns).where(eq(campaigns.id, id)))[0];
  const autoPauses = () => fx.db.select().from(activityLog).where(eq(activityLog.action, "campaign.autoPause"));

  it("pauses the branch's sending campaigns as branchDeleted, one row each; restoring leaves them paused", async () => {
    const a = await campaign(fx.miamiId, "sending", "01012345678");
    const b = await campaign(fx.miamiId, "sending", "01112345678");
    const draft = await campaign(fx.miamiId, "draft", "01212345678");
    const paused = await campaign(fx.miamiId, "paused", "01512345678");
    const other = await campaign(fx.seoufId, "sending", "01012345679");

    await deleteBranch(fx.db, owner, fx.miamiId, { confirmName: "ميامي" });

    for (const id of [a, b]) expect(await row(id)).toMatchObject({ status: "paused", pausedReason: "branchDeleted" });
    expect(await row(draft)).toMatchObject({ status: "draft", pausedReason: null });
    expect(await row(paused)).toMatchObject({ status: "paused", pausedReason: null });
    expect(await row(other)).toMatchObject({ status: "sending", pausedReason: null });
    const logs = await autoPauses();
    expect(logs.map((l) => l.entityId).sort()).toEqual([a, b].sort());
    for (const l of logs) {
      expect(l).toMatchObject({ entity: "campaign", centerId: fx.miamiId, userId: owner.userId, details: { reason: "branchDeleted" } });
    }

    await restoreBranch(fx.db, owner, fx.miamiId);
    for (const id of [a, b]) expect(await row(id)).toMatchObject({ status: "paused", pausedReason: "branchDeleted" });
    expect(await autoPauses()).toHaveLength(2);
  });

  it("a refused deletion pauses nothing", async () => {
    const a = await campaign(fx.miamiId, "sending", "01012345678");
    await expect(deleteBranch(fx.db, owner, fx.miamiId, { confirmName: "x" })).rejects.toBeInstanceOf(ValidationError);
    expect((await row(a)).status).toBe("sending");
    expect(await autoPauses()).toHaveLength(0);
  });
});

describe("restoreBranch", () => {
  it("unbans only the accounts the deletion banned", async () => {
    await fx.db.update(user).set({ banned: true, banReason: "deactivated" }).where(eq(user.id, staffA.userId));
    await deleteBranch(fx.db, owner, fx.miamiId, { confirmName: "ميامي" });
    await restoreBranch(fx.db, owner, fx.miamiId);

    expect(await loadActor(fx.db, staffA.userId)).toBeNull();
    expect(await loadActor(fx.db, staffB.userId)).not.toBeNull();
    expect(await loadActor(fx.db, manager.userId)).not.toBeNull();
    expect(await fx.db.select().from(levels).where(eq(levels.centerId, fx.miamiId))).toHaveLength(1);
    const [row] = await fx.db.select().from(centers).where(eq(centers.id, fx.miamiId));
    expect(row.deletedAt).toBeNull();
    expect(row.purgeAfter).toBeNull();
    expect((await fx.db.select().from(activityLog).where(eq(activityLog.action, "branch.restore")))).toHaveLength(1);
  });

  it("refuses after the window", async () => {
    await deleteBranch(fx.db, owner, fx.miamiId, { confirmName: "ميامي" });
    const [row] = await fx.db.select().from(centers).where(eq(centers.id, fx.miamiId));
    const late = new Date(row.purgeAfter!.getTime() + 1000);
    await expect(restoreBranch(fx.db, owner, fx.miamiId, late)).rejects.toMatchObject({
      payload: { code: "undoExpired" },
    });
  });

  it("is a not-found for a branch that isn't deleted", async () => {
    await expect(restoreBranch(fx.db, owner, fx.miamiId)).rejects.toMatchObject({ payload: { code: "notFound" } });
  });
});

describe("purgeDeletedBranches", () => {
  it("erases only due branches, once, leaving one log row", async () => {
    await deleteBranch(fx.db, owner, fx.miamiId, { confirmName: "ميامي" });
    const [row] = await fx.db.select().from(centers).where(eq(centers.id, fx.miamiId));
    const due = row.purgeAfter!;

    expect(await purgeDeletedBranches(fx.db, new Date(due.getTime() - 1000))).toEqual({ purged: [] });
    expect(await miamiRowCount()).toBeGreaterThan(0);

    expect(await purgeDeletedBranches(fx.db, due)).toEqual({ purged: [{ id: fx.miamiId, name: "ميامي" }] });
    expect(await miamiRowCount()).toBe(0);
    expect(await fx.db.select().from(centers).where(eq(centers.id, fx.miamiId))).toHaveLength(0);
    const logs = await fx.db.select().from(activityLog).where(eq(activityLog.action, "branch.purge"));
    expect(logs).toHaveLength(1);
    expect(logs[0].centerId).toBeNull();
    expect((logs[0].details as { name: string }).name).toBe("ميامي");

    expect(await fx.db.select().from(levels).where(eq(levels.centerId, fx.seoufId))).toHaveLength(1);
    expect(await fx.db.select().from(groups).where(eq(groups.centerId, fx.seoufId))).toHaveLength(1);

    expect(await purgeDeletedBranches(fx.db, due)).toEqual({ purged: [] });
    expect(await fx.db.select().from(activityLog).where(eq(activityLog.action, "branch.purge"))).toHaveLength(1);
  });
});

describe("students and branch deletion", () => {
  async function seedStudents() {
    const [group] = await fx.db.select().from(groups).where(eq(groups.centerId, fx.miamiId));
    const student = await makeStudent(fx, "miami", { levelId: group.levelId });
    const sibling = await makeStudent(fx, "miami", { levelId: group.levelId, parentId: student.parentId });
    await makeBatch(fx, "miami", 3);
    await fx.db.insert(enrollments).values({
      centerId: fx.miamiId,
      studentId: student.id,
      groupId: group.id,
      startDate: "2026-12-01",
    });
    // A family hidden by a clean-up still counts and is still erased.
    const [cleanup] = await fx.db
      .insert(termCleanups)
      .values({ centerId: fx.miamiId, purgeAfter: new Date(Date.now() + 1000) })
      .returning();
    const hidden = await makeParent(fx, "miami", { name: "مخفي", phone: "01012345678" });
    await fx.db.update(parents).set({ cleanupId: cleanup.id }).where(eq(parents.id, hidden.id));
    await makeStudent(fx, "seouf");
    return { student, sibling };
  }

  it("counts students and parents from their tables, not from accounts", async () => {
    await seedStudents();
    await makeActor(fx, { role: "student", center: "miami", username: "stud.login" });
    await deleteBranch(fx.db, owner, fx.miamiId, { confirmName: "ميامي" });
    const [log] = await fx.db.select().from(activityLog).where(eq(activityLog.action, "branch.delete"));
    const { counts } = log.details as { counts: Record<string, number> };
    expect([counts.students, counts.parents, counts.staffAccounts]).toEqual([2, 2, 3]);
  });

  it("erases students, parents, cards, batches, enrolments and clean-ups, but keeps the branch letter", async () => {
    await seedStudents();
    await deleteBranch(fx.db, owner, fx.miamiId, { confirmName: "ميامي" });
    const [row] = await fx.db.select().from(centers).where(eq(centers.id, fx.miamiId));
    expect((await purgeDeletedBranches(fx.db, row.purgeAfter!)).purged).toHaveLength(1);
    expect(await miamiRowCount()).toBe(0);
    expect(await fx.db.select().from(students).where(eq(students.centerId, fx.seoufId))).toHaveLength(1);
    const letters = await fx.db.select().from(codePrefixes).orderBy(codePrefixes.prefix);
    expect(letters.map((l) => [l.prefix, l.centerId, l.lastNumber])).toEqual([
      ["M", null, 5],
      ["S", fx.seoufId, 1],
    ]);
  });
});

describe("permission sets and branch deletion", () => {
  let setM: string;
  let setS: string;
  let setG: string;
  let holder: Actor;

  beforeEach(async () => {
    setM = await makePermissionSet(fx, { center: "miami", name: "M", permissions: ["groups.view"] });
    setS = await makePermissionSet(fx, { center: "seouf", name: "S", permissions: ["rooms.view"] });
    setG = await makePermissionSet(fx, { center: null, name: "G", permissions: ["levels.view"] });
    holder = await makeActor(fx, { role: "staff", center: "miami", username: "holder", permissionSetId: setM });
  });

  async function visibleSetIds() {
    const scope = await resolveCenterScope(fx.db, owner, "all");
    const rows = await fx.db
      .select({ id: permissionSets.id })
      .from(permissionSets)
      .where(or(centerFilter(permissionSets.centerId, scope), isNull(permissionSets.centerId)));
    return rows.map((r) => r.id).sort();
  }

  it("hides a deleted branch's sets, keeps others and the all-branches sets", async () => {
    expect(await visibleSetIds()).toEqual([setM, setS, setG].sort());
    await deleteBranch(fx.db, owner, fx.miamiId, { confirmName: "ميامي" });
    expect(await visibleSetIds()).toEqual([setS, setG].sort());
  });

  it("brings the sets back on undo with their holders still linked", async () => {
    await deleteBranch(fx.db, owner, fx.miamiId, { confirmName: "ميامي" });
    await restoreBranch(fx.db, owner, fx.miamiId);
    expect(await visibleSetIds()).toEqual([setM, setS, setG].sort());
    const [row] = await fx.db.select({ setId: user.permissionSetId }).from(user).where(eq(user.id, holder.userId));
    expect(row.setId).toBe(setM);
    expect([...(await loadActor(fx.db, holder.userId))!.permissions]).toEqual(["groups.view"]);
  });

  it("erases the branch's sets on purge, leaving other branches' and all-branches sets", async () => {
    await deleteBranch(fx.db, owner, fx.miamiId, { confirmName: "ميامي" });
    const [row] = await fx.db.select().from(centers).where(eq(centers.id, fx.miamiId));
    expect(await purgeDeletedBranches(fx.db, row.purgeAfter!)).toEqual({ purged: [{ id: fx.miamiId, name: "ميامي" }] });
    const left = (await fx.db.select({ id: permissionSets.id }).from(permissionSets)).map((r) => r.id).sort();
    expect(left).toEqual([setS, setG].sort());
    expect(await fx.db.select().from(user).where(eq(user.id, holder.userId))).toHaveLength(0);
  });
});
