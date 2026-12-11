import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { activityLog, parents, students, termCleanups, user } from "@/db/schema";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import type { Actor } from "@/server/actor";
import type { CenterScope } from "@/server/scope";
import {
  createParent,
  deleteParent,
  findParentByPhone,
  getParent,
  listParents,
  updateParent,
} from "@/server/students/parents";
import { createFixture, makeActor, makeLogin, makeParent, makeStudent, type Fixture } from "../../helpers/fixtures";
import { testScope } from "../../helpers/scope";

let fx: Fixture;
let owner: Actor;
let adder: Actor;
let parentViewer: Actor;
let parentStaff: Actor;
let plain: Actor;
let miami: CenterScope;
let seouf: CenterScope;
let all: CenterScope;

beforeAll(async () => {
  fx = await createFixture();
  owner = await makeActor(fx, { role: "owner", username: "owner1" });
  adder = await makeActor(fx, { role: "staff", center: "miami", username: "madder", permissions: ["students.add"] });
  parentViewer = await makeActor(fx, { role: "staff", center: "miami", username: "mpview", permissions: ["parents.view"] });
  parentStaff = await makeActor(fx, {
    role: "staff",
    center: "miami",
    username: "mpstaff",
    permissions: ["parents.view", "parents.add", "parents.edit", "parents.delete"],
  });
  plain = await makeActor(fx, { role: "staff", center: "miami", username: "mplain", permissions: ["students.view"] });
  miami = await testScope(fx, fx.miamiId);
  seouf = await testScope(fx, fx.seoufId);
  all = await testScope(fx, "all");
});

async function failure(p: Promise<unknown>) {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).not.toBeNull();
  return err;
}

async function hide(studentId: string) {
  const [cleanup] = await fx.db
    .insert(termCleanups)
    .values({ centerId: fx.miamiId, purgeAfter: new Date(Date.now() + 864e5) })
    .returning();
  await fx.db.update(students).set({ cleanupId: cleanup.id }).where(eq(students.id, studentId));
}

describe("findParentByPhone", () => {
  it("findParentByPhone matches across phone formats and returns children names", async () => {
    const parent = await makeParent(fx, "miami", { name: "أحمد سعيد", phone: "01012345678" });
    const a = await makeStudent(fx, "miami", { name: "يوسف", parentId: parent.id });
    const b = await makeStudent(fx, "miami", { name: "بسمة", parentId: parent.id });
    const gone = await makeStudent(fx, "miami", { name: "محذوف", parentId: parent.id });
    await fx.db.update(students).set({ deletedAt: new Date() }).where(eq(students.id, gone.id));
    const hidden = await makeStudent(fx, "miami", { name: "مخفي", parentId: parent.id });
    await hide(hidden.id);

    for (const raw of ["01012345678", "+20 10 1234 5678", "٠١٠١٢٣٤٥٦٧٨", "010-1234-5678", "0020 1012345678"]) {
      const found = await findParentByPhone(fx.db, adder, miami, raw);
      expect(found, raw).toEqual({
        id: parent.id,
        name: "أحمد سعيد",
        children: [
          { id: b.id, fullName: "بسمة" },
          { id: a.id, fullName: "يوسف" },
        ],
      });
    }
    expect(await findParentByPhone(fx.db, parentViewer, miami, "01012345678")).not.toBeNull();
    expect(await findParentByPhone(fx.db, adder, miami, "0101234567")).toBeNull();
    expect(await findParentByPhone(fx.db, adder, miami, "abc")).toBeNull();
    // One branch only: Seouf doesn't see Miami's family, and "all" must pick a branch.
    expect(await findParentByPhone(fx.db, owner, seouf, "01012345678")).toBeNull();
    expect(await failure(findParentByPhone(fx.db, owner, all, "01012345678"))).toBeInstanceOf(ForbiddenError);
    expect(await failure(findParentByPhone(fx.db, plain, miami, "01012345678"))).toBeInstanceOf(ForbiddenError);
    // A deleted parent isn't found.
    const old = await makeParent(fx, "miami", { name: "قديم", phone: "01000000099" });
    await fx.db.update(parents).set({ deletedAt: new Date() }).where(eq(parents.id, old.id));
    expect(await findParentByPhone(fx.db, adder, miami, "01000000099")).toBeNull();
  });
});

describe("createParent and updateParent", () => {
  it("creates with the phone as digits, and refuses a taken one", async () => {
    const { id } = await createParent(fx.db, parentStaff, miami, { name: " منى ", phone: "+20 11 2222 3333", phone2: "" });
    const [row] = await fx.db.select().from(parents).where(eq(parents.id, id));
    expect(row).toMatchObject({ centerId: fx.miamiId, name: "منى", phone: "01122223333", phone2: null });
    const err = await failure(createParent(fx.db, parentStaff, miami, { name: "تاني", phone: "01122223333" }));
    expect((err as ValidationError).payload).toEqual({ code: "parentPhoneTaken", params: { parentId: id } });
    expect((err as ValidationError).fieldErrors?.phone?.code).toBe("parentPhoneTaken");
    const bad = await failure(createParent(fx.db, parentStaff, miami, { name: "", phone: "12" }));
    expect((bad as ValidationError).fieldErrors).toMatchObject({ name: { code: "required" }, phone: { code: "phoneDigitsRange" } });
    expect(await failure(createParent(fx.db, adder, miami, { name: "س", phone: "01122220000" }))).toBeInstanceOf(
      ForbiddenError,
    );
    expect(await failure(createParent(fx.db, owner, all, { name: "س", phone: "01122220000" }))).toBeInstanceOf(
      ForbiddenError,
    );
    const log = await fx.db.select().from(activityLog).where(eq(activityLog.entityId, id));
    expect(log.map((l) => l.action)).toEqual(["parent.create"]);
  });

  it("updateParent phone clash → parentPhoneTaken", async () => {
    const a = await makeParent(fx, "miami", { name: "أ", phone: "01033334444" });
    const b = await makeParent(fx, "miami", { name: "ب", phone: "01033335555" });
    const err = await failure(updateParent(fx.db, parentStaff, miami, b.id, { name: "ب", phone: "0103 333 4444" }));
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as ValidationError).payload).toEqual({ code: "parentPhoneTaken", params: { parentId: a.id } });

    // Keeping its own phone is fine; the edit applies to the one family row.
    await updateParent(fx.db, parentStaff, miami, b.id, { name: "ب الجديد", phone: "01033335555", phone2: "01200000001" });
    const [row] = await fx.db.select().from(parents).where(eq(parents.id, b.id));
    expect(row).toMatchObject({ name: "ب الجديد", phone: "01033335555", phone2: "01200000001" });

    const seoufParent = await makeParent(fx, "seouf", { name: "س", phone: "01033336666" });
    expect(
      await failure(updateParent(fx.db, parentStaff, miami, seoufParent.id, { name: "x", phone: "01033336666" })),
    ).toBeInstanceOf(NotFoundError);
    expect(
      await failure(updateParent(fx.db, parentViewer, miami, b.id, { name: "x", phone: "01033335555" })),
    ).toBeInstanceOf(ForbiddenError);
  });
});

describe("deleteParent", () => {
  it("deleteParent with students → parentHasStudents; without → deleted", async () => {
    const parent = await makeParent(fx, "miami", { name: "أب", phone: "01055556666" });
    const kid = await makeStudent(fx, "miami", { parentId: parent.id });
    const err = await failure(deleteParent(fx.db, parentStaff, miami, parent.id));
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as ValidationError).payload.code).toBe("parentHasStudents");

    // Only a soft-deleted child left: the parent can go, and the login is banned.
    await fx.db.update(students).set({ deletedAt: new Date() }).where(eq(students.id, kid.id));
    const loginId = await makeLogin(fx, "miami", { parentId: parent.id }, "m01055556666");
    await deleteParent(fx.db, parentStaff, miami, parent.id);
    const [row] = await fx.db.select().from(parents).where(eq(parents.id, parent.id));
    expect(row.deletedAt).not.toBeNull();
    const [login] = await fx.db.select().from(user).where(eq(user.id, loginId));
    expect(login).toMatchObject({ banned: true, banReason: "parent-deleted" });
    expect(await failure(getParent(fx.db, parentStaff, miami, parent.id))).toBeInstanceOf(NotFoundError);
    // Its phone is free again.
    await createParent(fx.db, parentStaff, miami, { name: "عيلة جديدة", phone: "01055556666" });

    const lone = await makeParent(fx, "miami", { name: "وحيد", phone: "01055557777" });
    expect(await failure(deleteParent(fx.db, parentViewer, miami, lone.id))).toBeInstanceOf(ForbiddenError);
    await deleteParent(fx.db, parentStaff, miami, lone.id);
    const log = await fx.db.select().from(activityLog).where(eq(activityLog.entityId, lone.id));
    expect(log.map((l) => l.action)).toEqual(["parent.delete"]);
  });
});

describe("listParents and getParent", () => {
  it("listParents withoutStudents", async () => {
    const withKid = await makeParent(fx, "miami", { name: "زين بأبناء", phone: "01088880001" });
    await makeStudent(fx, "miami", { parentId: withKid.id });
    const onlyDeleted = await makeParent(fx, "miami", { name: "زين بمحذوف", phone: "01088880002" });
    const d = await makeStudent(fx, "miami", { parentId: onlyDeleted.id });
    await fx.db.update(students).set({ deletedAt: new Date() }).where(eq(students.id, d.id));
    const onlyHidden = await makeParent(fx, "miami", { name: "زين بمخفي", phone: "01088880003" });
    const h = await makeStudent(fx, "miami", { parentId: onlyHidden.id });
    await hide(h.id);
    const none = await makeParent(fx, "miami", { name: "زين وحيد", phone: "01088880004" });

    const names = async (withoutStudents?: boolean) =>
      (await listParents(fx.db, parentViewer, miami, { q: "زين", withoutStudents })).rows.map((p) => p.id);
    expect((await names()).sort()).toEqual([withKid.id, onlyDeleted.id, onlyHidden.id, none.id].sort());
    expect((await names(true)).sort()).toEqual([onlyDeleted.id, onlyHidden.id, none.id].sort());

    const rows = (await listParents(fx.db, parentViewer, miami, { q: "0108888 0001" })).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: withKid.id, phone: "01088880001", studentCount: 1 });
    expect((await listParents(fx.db, parentViewer, seouf, { q: "زين" })).rows).toEqual([]);
    expect(await failure(listParents(fx.db, plain, miami, {}))).toBeInstanceOf(ForbiddenError);
  });

  it("listParents shows at most 200 and says when more matched: 200 is the whole list, 201 is truncated", async () => {
    const more = (from: number, to: number) =>
      fx.db.insert(parents).values(
        Array.from({ length: to - from }, (_, i) => ({
          centerId: fx.miamiId,
          name: `عيلة كبيرة ${String(from + i).padStart(3, "0")}`,
          phone: `0155${String(from + i).padStart(7, "0")}`,
        })),
      );
    await more(0, 200);
    const page = await listParents(fx.db, parentViewer, miami, { q: "عيلة كبيرة" });
    expect(page.rows).toHaveLength(200);
    expect(page.truncated).toBe(false);

    await more(200, 201);
    const over = await listParents(fx.db, parentViewer, miami, { q: "عيلة كبيرة" });
    expect(over.rows).toHaveLength(200);
    expect(over.truncated).toBe(true);
    expect(over.rows.at(-1)?.name).toBe("عيلة كبيرة 199");
  });

  it("getParent lists the children and the login; another branch's parent is not found", async () => {
    const parent = await makeParent(fx, "miami", { name: "أم", phone: "01099998888" });
    const kid = await makeStudent(fx, "miami", { name: "بنت", parentId: parent.id });
    const loginId = await makeLogin(fx, "miami", { parentId: parent.id }, "m01099998888");
    const p = await getParent(fx.db, parentViewer, miami, parent.id);
    expect(p).toMatchObject({
      id: parent.id,
      name: "أم",
      phone: "01099998888",
      phone2: null,
      login: { userId: loginId, username: "m01099998888", banned: false },
    });
    expect(p.children).toEqual([{ id: kid.id, fullName: "بنت", code: kid.code, status: "active", deleted: false }]);
    const seoufParent = await makeParent(fx, "seouf", { name: "س", phone: "01099997777" });
    expect(await failure(getParent(fx.db, parentViewer, miami, seoufParent.id))).toBeInstanceOf(NotFoundError);
  });
});
