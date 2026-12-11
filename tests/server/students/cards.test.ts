import { and, eq, inArray, sql } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { activityLog, cardBatches, centers, codePrefixes, studentCards, students, termCleanups } from "@/db/schema";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { PERMISSIONS } from "@/lib/permissions";
import type { Actor } from "@/server/actor";
import { createBranch } from "@/server/branches/branches";
import { purgeDeletedBranches } from "@/server/branches/deletion";
import { formatStudentCode } from "@/lib/student-code";
import { resolveCenterScope, type CenterScope } from "@/server/scope";
import {
  branchCardSummary,
  branchPhones,
  SiteUrlNotSetError,
  cardUrls,
  createCardBatch,
  getBatchPrintData,
  listCardBatches,
  lookupCard,
} from "@/server/students/cards";
import { createFixture, makeActor, makeBatch, makeStudent, type Fixture } from "../../helpers/fixtures";
import { testScope } from "../../helpers/scope";

let fx: Fixture;
let owner: Actor;
let miamiManager: Actor;
let seoufManager: Actor;
let allStaff: Actor;
let viewer: Actor;
let adder: Actor;
let plainStaff: Actor;
let miami: CenterScope;
let seouf: CenterScope;
let all: CenterScope;

beforeAll(async () => {
  fx = await createFixture();
  owner = await makeActor(fx, { role: "owner", username: "owner1" });
  miamiManager = await makeActor(fx, { role: "manager", center: "miami", username: "mmanager" });
  seoufManager = await makeActor(fx, { role: "manager", center: "seouf", username: "smanager" });
  allStaff = await makeActor(fx, { role: "staff", center: "miami", username: "mall", permissions: [...PERMISSIONS] });
  viewer = await makeActor(fx, { role: "staff", center: "miami", username: "mviewer", permissions: ["students.view"] });
  adder = await makeActor(fx, { role: "staff", center: "miami", username: "madder", permissions: ["students.add"] });
  plainStaff = await makeActor(fx, { role: "staff", center: "miami", username: "mplain", permissions: ["rooms.view"] });
  miami = await testScope(fx, fx.miamiId);
  seouf = await testScope(fx, fx.seoufId);
  all = await testScope(fx, "all");
});

async function failure(p: Promise<unknown>) {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).not.toBeNull();
  return err;
}

async function numbersOf(batchId: string): Promise<number[]> {
  const rows = await fx.db
    .select({ number: studentCards.number })
    .from(studentCards)
    .where(eq(studentCards.batchId, batchId))
    .orderBy(studentCards.number);
  return rows.map((r) => r.number);
}

describe("createCardBatch", () => {
  it("the first Miami batch of 5000 is M-000001..M-005000 and the next starts at M-005001", async () => {
    // Its own fixture, so no other test's Miami cards come first.
    const fx = await createFixture();
    const owner = await makeActor(fx, { role: "owner", username: "owner1" });
    const miamiManager = await makeActor(fx, { role: "manager", center: "miami", username: "mmanager" });
    const miami = await testScope(fx, fx.miamiId);
    const first = await createCardBatch(fx.db, owner, miami, { count: 5000, note: " طلبية مارس " });
    expect([first.firstCode, first.lastCode]).toEqual(["M-000001", "M-005000"]);

    const [batch] = await fx.db.select().from(cardBatches).where(eq(cardBatches.id, first.id));
    expect([batch.centerId, batch.firstNumber, batch.lastNumber, batch.count, batch.note, batch.createdBy]).toEqual([
      fx.miamiId,
      1,
      5000,
      5000,
      "طلبية مارس",
      owner.userId,
    ]);
    const [cards] = await fx.db
      .select({
        n: sql<number>`count(*)::int`,
        blank: sql<number>`count(*) filter (where ${studentCards.status} = 'blank')::int`,
        min: sql<string>`min(${studentCards.code})`,
        max: sql<string>`max(${studentCards.code})`,
      })
      .from(studentCards)
      .where(and(eq(studentCards.batchId, first.id), eq(studentCards.centerId, fx.miamiId)));
    expect(cards).toEqual({ n: 5000, blank: 5000, min: "M-000001", max: "M-005000" });
    const [mid] = await fx.db.select().from(studentCards).where(eq(studentCards.number, 123));
    expect(mid.code).toBe("M-000123");

    const [letter] = await fx.db.select().from(codePrefixes).where(eq(codePrefixes.prefix, "M"));
    expect(letter.lastNumber).toBe(5000);
    const logs = await fx.db.select().from(activityLog).where(eq(activityLog.entityId, first.id));
    expect(logs.map((l) => [l.action, l.entity, l.centerId, l.userId, l.details])).toEqual([
      ["card_batch.create", "card_batch", fx.miamiId, owner.userId, { first: 1, last: 5000, count: 5000 }],
    ]);

    const next = await createCardBatch(fx.db, miamiManager, miami, { count: "٢" });
    expect([next.firstCode, next.lastCode]).toEqual(["M-005001", "M-005002"]);
    const [nextBatch] = await fx.db.select().from(cardBatches).where(eq(cardBatches.id, next.id));
    expect(nextBatch.note).toBeNull();
  });

  it("two concurrent createCardBatch calls never overlap", async () => {
    const [a, b] = await Promise.all([
      createCardBatch(fx.db, owner, miami, { count: 3 }),
      createCardBatch(fx.db, miamiManager, miami, { count: 3 }),
    ]);
    const numbers = [...(await numbersOf(a.id)), ...(await numbersOf(b.id))];
    expect(numbers).toHaveLength(6);
    expect(new Set(numbers).size).toBe(6);
    const sorted = [...numbers].sort((x, y) => x - y);
    expect(sorted[5] - sorted[0]).toBe(5);
  });

  it("a batch after the branch's letter was erased and recreated is refused (prefixUsed), so numbers never restart", async () => {
    const { id } = await createBranch(fx.db, owner, { name: "مؤقت", code: "temp-t", codePrefix: "T" });
    const temp = await testScope(fx, id);
    const made = await createCardBatch(fx.db, owner, temp, { count: 4 });
    expect(made.lastCode).toBe("T-000004");

    const past = new Date(Date.now() - 60_000);
    await fx.db.update(centers).set({ deletedAt: past, purgeAfter: past }).where(eq(centers.id, id));
    expect((await purgeDeletedBranches(fx.db)).purged.map((p) => p.id)).toEqual([id]);
    expect(await fx.db.select().from(cardBatches).where(eq(cardBatches.id, made.id))).toEqual([]);

    const err = (await failure(createBranch(fx.db, owner, { name: "تاني", code: "again-t", codePrefix: "T" }))) as ValidationError;
    expect(err).toBeInstanceOf(ValidationError);
    expect(err.fieldErrors).toEqual({ codePrefix: { code: "prefixUsed" } });
    const [letter] = await fx.db.select().from(codePrefixes).where(eq(codePrefixes.prefix, "T"));
    expect([letter.centerId, letter.lastNumber]).toEqual([null, 4]);
  });

  it("count 0, 10001 and 'abc' are refused with batchCountRange", async () => {
    const before = await fx.db.select({ id: cardBatches.id }).from(cardBatches).where(eq(cardBatches.centerId, fx.seoufId));
    const [letterBefore] = await fx.db.select().from(codePrefixes).where(eq(codePrefixes.prefix, "S"));
    for (const count of [0, "0", 10001, "10001", "abc", "", -3, 2.5, undefined, null]) {
      const err = (await failure(createCardBatch(fx.db, owner, seouf, { count }))) as ValidationError;
      expect(err, String(count)).toBeInstanceOf(ValidationError);
      expect(err.fieldErrors?.count?.code, String(count)).toBe("batchCountRange");
    }
    const tooLong = (await failure(createCardBatch(fx.db, owner, seouf, { count: 1, note: "x".repeat(61) }))) as ValidationError;
    expect(tooLong.fieldErrors?.note).toEqual({ code: "tooLong", params: { max: 60 } });
    const after = await fx.db.select({ id: cardBatches.id }).from(cardBatches).where(eq(cardBatches.centerId, fx.seoufId));
    expect(after).toEqual(before);
    const [letterAfter] = await fx.db.select().from(codePrefixes).where(eq(codePrefixes.prefix, "S"));
    expect(letterAfter.lastNumber).toBe(letterBefore.lastNumber);
  });

  it("refuses a batch past 999999 with codesExhausted, changing nothing", async () => {
    const { id } = await createBranch(fx.db, owner, { name: "آخر", code: "last-z", codePrefix: "Z" });
    const z = await testScope(fx, id);
    await fx.db.update(codePrefixes).set({ lastNumber: 999_998 }).where(eq(codePrefixes.prefix, "Z"));
    const err = (await failure(createCardBatch(fx.db, owner, z, { count: 2 }))) as ValidationError;
    expect(err).toBeInstanceOf(ValidationError);
    expect(err.payload.code).toBe("codesExhausted");
    const ok = await createCardBatch(fx.db, owner, z, { count: 1 });
    expect(ok.lastCode).toBe("Z-999999");
    const [letter] = await fx.db.select().from(codePrefixes).where(eq(codePrefixes.prefix, "Z"));
    expect(letter.lastNumber).toBe(999_999);
  });

  it("staff (even with every cell) and managers of Seouf cannot create a Miami batch", async () => {
    await expect(createCardBatch(fx.db, allStaff, miami, { count: 1 })).rejects.toBeInstanceOf(ForbiddenError);

    const pinned = await resolveCenterScope(fx.db, seoufManager, fx.miamiId);
    expect(pinned).toMatchObject({ kind: "one", centerId: fx.seoufId });
    const [letter] = await fx.db.select().from(codePrefixes).where(eq(codePrefixes.prefix, "S"));
    const made = await createCardBatch(fx.db, seoufManager, pinned, { count: 1 });
    expect(made.firstCode).toBe(formatStudentCode("S", letter.lastNumber + 1));
    const [batch] = await fx.db.select().from(cardBatches).where(eq(cardBatches.id, made.id));
    expect(batch.centerId).toBe(fx.seoufId);
  });

  it("an all-branches scope is refused with chooseBranch", async () => {
    const err = await failure(createCardBatch(fx.db, owner, all, { count: 1 }));
    expect(err).toBeInstanceOf(ForbiddenError);
    expect((err as ForbiddenError).payload.code).toBe("chooseBranch");
  });
});

describe("lookupCard", () => {
  it("blank, active, retired(lost) with currentCode, otherBranch for 'S-000001' in Miami scope, unknown for 'M-999999', invalid for 'zzz'", async () => {
    const batch = await makeBatch(fx, "miami", 3);
    const [blankCode, newCode] = batch.codes;

    const kid = await makeStudent(fx, "miami", { name: "كريم" });
    expect(await lookupCard(fx.db, viewer, miami, kid.code.toLowerCase().replace("-", ""))).toEqual({
      kind: "active",
      code: kid.code,
      studentId: kid.id,
      studentName: "كريم",
      studentCode: kid.code,
      deleted: false,
    });

    expect(await lookupCard(fx.db, adder, miami, ` ${blankCode} `)).toEqual({ kind: "blank", code: blankCode });

    // Lost: the old card retires and a new blank card becomes the student's.
    await fx.db
      .update(studentCards)
      .set({ status: "retired", retiredReason: "lost", retiredAt: new Date() })
      .where(eq(studentCards.id, kid.cardId));
    await fx.db
      .update(studentCards)
      .set({ status: "active", studentId: kid.id, assignedAt: new Date() })
      .where(eq(studentCards.code, newCode));
    expect(await lookupCard(fx.db, viewer, miami, kid.code)).toEqual({
      kind: "retired",
      code: kid.code,
      reason: "lost",
      studentId: kid.id,
      studentName: "كريم",
      currentCode: newCode,
    });
    expect(await lookupCard(fx.db, viewer, miami, newCode)).toMatchObject({
      kind: "active",
      code: newCode,
      studentCode: kid.code,
    });

    await makeStudent(fx, "seouf");
    expect(await lookupCard(fx.db, viewer, miami, "S-000001")).toEqual({ kind: "otherBranch" });
    expect(await lookupCard(fx.db, viewer, miami, "QQ-000001")).toEqual({ kind: "otherBranch" });
    expect(await lookupCard(fx.db, viewer, miami, "M-999999")).toEqual({ kind: "unknown" });
    for (const raw of ["zzz", "", "M-0000001", "M-000000", 123, null, undefined, { code: "M-000001" }]) {
      expect(await lookupCard(fx.db, viewer, miami, raw), String(raw)).toEqual({ kind: "invalid" });
    }
  });

  it("reads a code typed on an Arabic keyboard layout and in Arabic-Indic digits", async () => {
    const kid = await makeStudent(fx, "miami", { name: "منى" });
    const digits = kid.code.slice(2);
    const arabicDigits = digits.replace(/\d/g, (d) => String.fromCharCode(0x0660 + Number(d)));
    expect(await lookupCard(fx.db, viewer, miami, `ة-${arabicDigits}`)).toMatchObject({ kind: "active", studentId: kid.id });
  });

  it("a soft-deleted student's card reads active with deleted: true", async () => {
    const kid = await makeStudent(fx, "miami", { name: "محذوف" });
    await fx.db.update(students).set({ deletedAt: new Date() }).where(eq(students.id, kid.id));
    expect(await lookupCard(fx.db, viewer, miami, kid.code)).toMatchObject({ kind: "active", deleted: true });
  });

  it("a student hidden by a clean-up resolves as retired with reason term and no name", async () => {
    const kid = await makeStudent(fx, "miami", { name: "مخفي" });
    const [cleanup] = await fx.db
      .insert(termCleanups)
      .values({ centerId: fx.miamiId, purgeAfter: new Date(Date.now() + 60_000) })
      .returning({ id: termCleanups.id });
    await fx.db.update(students).set({ cleanupId: cleanup.id }).where(eq(students.id, kid.id));
    const found = await lookupCard(fx.db, viewer, miami, kid.code);
    expect(found).toEqual({
      kind: "retired",
      code: kid.code,
      reason: "term",
      studentId: null,
      studentName: null,
      currentCode: null,
    });
    expect(JSON.stringify(found)).not.toContain("مخفي");
  });

  it("a term-retired card whose student was erased says so with no student", async () => {
    const batch = await makeBatch(fx, "miami", 1);
    await fx.db
      .update(studentCards)
      .set({ status: "retired", retiredReason: "term", retiredAt: new Date(), assignedAt: new Date() })
      .where(eq(studentCards.code, batch.codes[0]));
    expect(await lookupCard(fx.db, viewer, miami, batch.codes[0])).toEqual({
      kind: "retired",
      code: batch.codes[0],
      reason: "term",
      studentId: null,
      studentName: null,
      currentCode: null,
    });
  });

  it("lookupCard of a Seouf code from a Miami actor never returns Seouf names", async () => {
    const seoufKid = await makeStudent(fx, "seouf", { name: "سري جدا" });
    const pinned = await resolveCenterScope(fx.db, miamiManager, fx.seoufId);
    for (const [actor, scope] of [
      [miamiManager, pinned],
      [owner, miami],
      [viewer, miami],
    ] as const) {
      const found = await lookupCard(fx.db, actor, scope, seoufKid.code);
      expect(found).toEqual({ kind: "otherBranch" });
      expect(JSON.stringify(found)).not.toContain("سري");
    }
  });

  it("needs students.view or students.add, and one branch", async () => {
    await expect(lookupCard(fx.db, plainStaff, miami, "M-000001")).rejects.toBeInstanceOf(ForbiddenError);
    const err = await failure(lookupCard(fx.db, owner, all, "M-000001"));
    expect(err).toBeInstanceOf(ForbiddenError);
    expect((err as ForbiddenError).payload.code).toBe("chooseBranch");
  });
});

describe("branchPhones", () => {
  it('branchPhones splits "01500808467 / 01208843338\n035500161" into three numbers and caps at 4', () => {
    expect(branchPhones("01500808467 / 01208843338\n035500161")).toEqual(["01500808467", "01208843338", "035500161"]);
    expect(branchPhones("01500808467, 01208843338, 035500161, 035480054, 01011112222")).toEqual([
      "01500808467",
      "01208843338",
      "035500161",
      "035480054",
    ]);
    expect(branchPhones("٠١٥٠٠٨٠٨٤٦٧ / 03-5551234")).toEqual(["01500808467", "035551234"]);
    expect(branchPhones(null)).toEqual([]);
    expect(branchPhones(" / ")).toEqual([]);
  });
});

describe("getBatchPrintData", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("picks the first phone from '٠١٠١٢٣٤٥٦٧٨ / 03-5551234', and null for empty phones", async () => {
    vi.stubEnv("SITE_URL", "https://saqr.example");
    const batch = await makeBatch(fx, "miami", 2);
    await fx.db
      .update(centers)
      .set({ phones: "٠١٠١٢٣٤٥٦٧٨ / 03-5551234", address: "  36 ش أبو العرب، ميامي  " })
      .where(eq(centers.id, fx.miamiId));
    const [center] = await fx.db.select().from(centers).where(eq(centers.id, fx.miamiId));
    expect(await getBatchPrintData(fx.db, owner, miami, batch.id)).toEqual({
      prefix: "M",
      firstNumber: batch.firstNumber,
      lastNumber: batch.lastNumber,
      branchName: center.name,
      branchNameEn: center.nameEn,
      branchPhone: "01012345678",
      branchPhones: ["01012345678", "035551234"],
      branchAddress: "36 ش أبو العرب، ميامي",
      loginUrl: "https://saqr.example/ar/login",
      linksUrl: "https://saqr.example/ar/links",
    });

    for (const address of [null, "", "   "]) {
      await fx.db.update(centers).set({ address }).where(eq(centers.id, fx.miamiId));
      expect((await getBatchPrintData(fx.db, miamiManager, miami, batch.id)).branchAddress, String(address)).toBeNull();
    }

    const cases: [string | null, string | null][] = [
      ["", null],
      [null, null],
      ["  /  ", null],
      ["123 ، 0225551234", "0225551234"],
      ["0100 / +20 100 123 4567", "201001234567"],
      ["ext 12; 03-555-1234\n0100", "035551234"],
      [`ext 12${String.fromCharCode(0x061b)} 0225551234`, "0225551234"],
      ["0".repeat(16) + ", 01112223334", "01112223334"],
    ];
    for (const [phones, expected] of cases) {
      await fx.db.update(centers).set({ phones }).where(eq(centers.id, fx.miamiId));
      expect((await getBatchPrintData(fx.db, miamiManager, miami, batch.id)).branchPhone, String(phones)).toBe(expected);
    }
  });

  it("in production, a missing or local SITE_URL refuses the print data with siteUrlNotSet", async () => {
    const batch = await makeBatch(fx, "miami", 1);
    vi.stubEnv("NODE_ENV", "production");
    for (const url of ["", "http://localhost:3000", "http://127.0.0.1:3000", "http://[::1]:3000", "https://localhost"]) {
      vi.stubEnv("SITE_URL", url);
      const err = await failure(getBatchPrintData(fx.db, owner, miami, batch.id));
      expect(err, url).toBeInstanceOf(SiteUrlNotSetError);
      expect((err as SiteUrlNotSetError).payload).toEqual({ code: "siteUrlNotSet" });
    }
    vi.stubEnv("SITE_URL", "https://saqr.example");
    expect(cardUrls()).toEqual({ loginUrl: "https://saqr.example/ar/login", linksUrl: "https://saqr.example/ar/links" });
    expect((await getBatchPrintData(fx.db, owner, miami, batch.id)).linksUrl).toBe("https://saqr.example/ar/links");
  });

  it("in development and tests, the local default is fine", () => {
    vi.stubEnv("SITE_URL", "");
    for (const env of ["development", "test"]) {
      vi.stubEnv("NODE_ENV", env);
      expect(cardUrls()).toEqual({ loginUrl: "http://localhost:3000/ar/login", linksUrl: "http://localhost:3000/ar/links" });
    }
  });

  it("another branch's batch, a malformed id and staff are refused", async () => {
    const seoufBatch = await makeBatch(fx, "seouf", 1);
    await expect(getBatchPrintData(fx.db, miamiManager, miami, seoufBatch.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(getBatchPrintData(fx.db, owner, miami, "nope")).rejects.toBeInstanceOf(NotFoundError);
    await expect(getBatchPrintData(fx.db, allStaff, seouf, seoufBatch.id)).rejects.toBeInstanceOf(ForbiddenError);
    expect((await getBatchPrintData(fx.db, owner, all, seoufBatch.id)).prefix).toBe("S");
  });
});

describe("listCardBatches and branchCardSummary", () => {
  it("listCardBatches counts blank/active/retired per batch", async () => {
    const older = await createCardBatch(fx.db, owner, miami, { count: 4 });
    await makeBatch(fx, "seouf", 1);
    const made = await createCardBatch(fx.db, miamiManager, miami, { count: 3, note: "تجربة" });
    const [c1, c2] = (
      await fx.db.select({ code: studentCards.code }).from(studentCards).where(eq(studentCards.batchId, made.id)).orderBy(studentCards.number)
    ).map((r) => r.code);
    await makeStudent(fx, "miami", { code: c1 });
    const lost = await makeStudent(fx, "miami", { code: c2 });
    await fx.db
      .update(studentCards)
      .set({ status: "retired", retiredReason: "lost", retiredAt: new Date() })
      .where(eq(studentCards.id, lost.cardId));

    const list = await listCardBatches(fx.db, owner, miami);
    expect(list[0]).toMatchObject({
      id: made.id,
      centerId: fx.miamiId,
      firstCode: made.firstCode,
      lastCode: made.lastCode,
      count: 3,
      note: "تجربة",
      createdByName: "mmanager",
      blank: 1,
      active: 1,
      retired: 1,
    });
    expect(list[0].createdAt).toBeInstanceOf(Date);
    expect(typeof list[0].centerName).toBe("string");
    // Newest first, Miami only.
    const times = list.map((b) => b.createdAt.getTime());
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    expect(list.every((b) => b.centerId === fx.miamiId)).toBe(true);
    const untouched = list.find((b) => b.id === older.id)!;
    expect([untouched.count, untouched.blank, untouched.active, untouched.retired]).toEqual([4, 4, 0, 0]);
    expect(list.findIndex((b) => b.id === older.id)).toBeGreaterThan(0);

    const everywhere = await listCardBatches(fx.db, owner, all);
    expect(new Set(everywhere.map((b) => b.centerId))).toEqual(new Set([fx.miamiId, fx.seoufId]));
    expect((await listCardBatches(fx.db, seoufManager, seouf)).every((b) => b.centerId === fx.seoufId)).toBe(true);
  });

  it("branchCardSummary totals the scope's cards by state", async () => {
    const totals = async (centerId: string) => {
      const rows = await fx.db
        .select({ status: studentCards.status, n: sql<number>`count(*)::int` })
        .from(studentCards)
        .where(inArray(studentCards.centerId, [centerId]))
        .groupBy(studentCards.status);
      const out = { blank: 0, active: 0, retired: 0 };
      for (const r of rows) out[r.status] = r.n;
      return out;
    };
    const before = await branchCardSummary(fx.db, miamiManager, miami);
    const batch = await makeBatch(fx, "miami", 4);
    await makeStudent(fx, "miami", { code: batch.codes[0] });
    const lost = await makeStudent(fx, "miami", { code: batch.codes[1] });
    await fx.db
      .update(studentCards)
      .set({ status: "retired", retiredReason: "lost", retiredAt: new Date() })
      .where(eq(studentCards.id, lost.cardId));
    await makeBatch(fx, "seouf", 2);

    const m = await branchCardSummary(fx.db, miamiManager, miami);
    expect(m).toEqual({ blank: before.blank + 2, active: before.active + 1, retired: before.retired + 1 });
    expect(m).toEqual(await totals(fx.miamiId));
    const s = await totals(fx.seoufId);
    expect(await branchCardSummary(fx.db, owner, all)).toEqual({
      blank: m.blank + s.blank,
      active: m.active + s.active,
      retired: m.retired + s.retired,
    });
  });

  it("staff, whatever they hold, can't list batches or see the summary", async () => {
    await expect(listCardBatches(fx.db, allStaff, miami)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(branchCardSummary(fx.db, allStaff, miami)).rejects.toBeInstanceOf(ForbiddenError);
  });
});
