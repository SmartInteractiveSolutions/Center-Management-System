import { and, eq, isNull, or } from "drizzle-orm";
import { centers, codePrefixes, permissionSets, user } from "@/db/schema";
import type { Db } from "@/db/types";
import type { Permission } from "@/lib/permissions";
import { normalizeUsername, type Role } from "@/lib/roles";
import type { Auth } from "@/server/auth-config";
import { createAuthUser } from "@/server/auth-users";

/** The platform maintainer's account: signs in with its real email (or its username). */
export type DeveloperSeed = { email: string; username: string; password: string; name: string };

/**
 * The seed creates the developer, never an owner: the developer creates the owners'
 * accounts later (accounts screen), and an owner may add more owners.
 */
export type SeedOptions = {
  developer: DeveloperSeed;
  demo?: boolean;
  /** Receives non-fatal notices (default: console.warn). Never given secrets or emails. */
  onWarning?: (message: string) => void;
};

export type SeedResult = { miamiId: string; seoufId: string; developerId: string };

/** The public password every demo account is created with. Never log it. */
export const DEMO_PASSWORD = "demo1234";

const CENTERS = [
  { code: "miami", name: "ميامي", codePrefix: "M" },
  { code: "seouf", name: "السيوف", codePrefix: "S" },
] as const;

type DemoAccount = {
  username: string;
  name: string;
  role: Role;
  center: "miami" | "seouf";
  /** Staff only: linked to `DEMO_PERMISSION_SET` when it has no set yet. */
  demoSet?: true;
};

/** The demo staff's set; `removeDemoAccounts` deletes it once nobody holds it. */
export const DEMO_PERMISSION_SET = {
  center: "miami",
  name: "صلاحيات موظف ميامي",
  permissions: ["attendance.view", "attendance.add", "payments.view", "payments.add"],
} as const satisfies { center: "miami" | "seouf"; name: string; permissions: readonly Permission[] };

const DEMO_ACCOUNTS: readonly DemoAccount[] = [
  { username: "manager.miami", name: "مدير ميامي", role: "manager", center: "miami" },
  { username: "manager.seouf", name: "مدير السيوف", role: "manager", center: "seouf" },
  {
    username: "staff.miami",
    name: "موظف ميامي",
    role: "staff",
    center: "miami",
    demoSet: true,
  },
  { username: "student.demo", name: "طالب تجريبي", role: "student", center: "miami" },
  { username: "parent.demo", name: "ولي أمر تجريبي", role: "parent", center: "miami" },
];

/** Usernames of the demo accounts (they all share the public DEMO_PASSWORD). */
export const DEMO_USERNAMES: readonly string[] = DEMO_ACCOUNTS.map((a) => a.username);

/**
 * Insert-if-missing by unique `code` (never overwrites an edited name), then read the id.
 * Also puts the branch letter on the permanent list (`code_prefixes`), as `createBranch`
 * does; migration 0008 only backfilled the branches that existed when it ran.
 */
async function ensureCenter(db: Db, c: (typeof CENTERS)[number]): Promise<string> {
  await db.insert(centers).values(c).onConflictDoNothing({ target: centers.code });
  const [row] = await db
    .select({ id: centers.id, codePrefix: centers.codePrefix })
    .from(centers)
    .where(eq(centers.code, c.code));
  await db.insert(codePrefixes).values({ prefix: row.codePrefix, centerId: row.id }).onConflictDoNothing();
  return row.id;
}

/** Insert-if-missing by (center, name), never overwriting an edited set, then read the id. */
async function ensureDemoSet(db: Db, centerId: string): Promise<string> {
  const where = and(eq(permissionSets.centerId, centerId), eq(permissionSets.name, DEMO_PERMISSION_SET.name));
  const [existing] = await db.select({ id: permissionSets.id }).from(permissionSets).where(where);
  if (existing) return existing.id;
  const [created] = await db
    .insert(permissionSets)
    .values({ centerId, name: DEMO_PERMISSION_SET.name, permissions: [...DEMO_PERMISSION_SET.permissions] })
    .returning({ id: permissionSets.id });
  return created.id;
}

/**
 * Returns the existing user's id (matched on the normalized username) or creates the
 * account. An existing account with a different role is an error, never reused.
 */
async function ensureUser(
  db: Db,
  auth: Auth,
  input: Parameters<typeof createAuthUser>[1],
): Promise<string> {
  const username = normalizeUsername(input.username);
  const [existing] = await db
    .select({ id: user.id, role: user.role })
    .from(user)
    .where(eq(user.username, username));
  if (existing) {
    if (existing.role !== input.role) {
      throw new Error(
        `User "${username}" already exists with role "${existing.role}" (expected "${input.role}"); refusing to reuse it.`,
      );
    }
    return existing.id;
  }
  return (await createAuthUser(auth, { ...input, username })).id;
}

/**
 * Returns the developer's id, creating the account only when no developer exists.
 *
 * An existing developer matched by username OR email is reused as is (never edited);
 * `warn` is told when its stored email differs from DEV_EMAIL. Aborts, without
 * creating anything, when that username or email belongs to another role, or when a
 * different developer already exists (never a second developer). Messages never
 * contain an email address.
 */
async function ensureDeveloper(
  db: Db,
  auth: Auth,
  dev: DeveloperSeed,
  warn: (message: string) => void,
): Promise<string> {
  const username = normalizeUsername(dev.username);
  const email = dev.email.trim().toLowerCase();

  const matches = await db
    .select({ id: user.id, role: user.role, username: user.username, email: user.email })
    .from(user)
    .where(or(eq(user.username, username), eq(user.email, email)));
  const wrongRole = matches.find((m) => m.role !== "developer");
  if (wrongRole) {
    throw new Error(
      `User "${wrongRole.username}" already exists with role "${wrongRole.role}" (expected "developer"); refusing to reuse it.`,
    );
  }
  if (matches.length > 0) {
    const existing = matches[0];
    if (existing.email !== email) {
      warn(
        `Warning: the existing developer "${existing.username}" was kept with its stored email, ` +
          `which differs from DEV_EMAIL. The seed never edits accounts.`,
      );
    }
    return existing.id;
  }

  const [other] = await db
    .select({ username: user.username })
    .from(user)
    .where(eq(user.role, "developer"))
    .limit(1);
  if (other) {
    throw new Error(
      `A developer already exists ("${other.username}"); refusing to create a second developer "${username}". ` +
        `Set DEV_USERNAME to "${other.username}" to re-run the seed.`,
    );
  }

  const created = await createAuthUser(auth, {
    username,
    email,
    password: dev.password,
    name: dev.name,
    role: "developer",
    centerId: null,
  });
  return created.id;
}

/** Idempotent: safe to run any number of times. Pure — callers supply `db` and `auth`. */
export async function seed(db: Db, auth: Auth, opts: SeedOptions): Promise<SeedResult> {
  const ids: Record<string, string> = {};
  for (const c of CENTERS) ids[c.code] = await ensureCenter(db, c);

  const developerId = await ensureDeveloper(
    db,
    auth,
    opts.developer,
    opts.onWarning ?? ((message) => console.warn(message)),
  );

  if (opts.demo) {
    for (const a of DEMO_ACCOUNTS) {
      const userId = await ensureUser(db, auth, {
        username: a.username,
        password: DEMO_PASSWORD,
        name: a.name,
        role: a.role,
        centerId: ids[a.center],
      });
      if (a.demoSet) {
        const setId = await ensureDemoSet(db, ids[DEMO_PERMISSION_SET.center]);
        await db
          .update(user)
          .set({ permissionSetId: setId })
          .where(and(eq(user.id, userId), isNull(user.permissionSetId)));
      }
    }
  }

  return { miamiId: ids.miami, seoufId: ids.seouf, developerId };
}
