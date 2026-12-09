import { eq } from "drizzle-orm";
import { permissionSets, user } from "@/db/schema";
import { seed } from "@/db/seed";
import type { Db } from "@/db/types";
import type { Permission } from "@/lib/permissions";
import type { Role } from "@/lib/roles";
import { loadActor, type Actor } from "@/server/actor";
import { createAuth, type Auth } from "@/server/auth-config";
import { createAuthUser } from "@/server/auth-users";
import { createTestDb } from "./test-db";

export type Fixture = {
  db: Db;
  auth: Auth;
  miamiId: string;
  seoufId: string;
  developer: Actor;
};

const DEVELOPER = {
  email: "dev@example.test",
  username: "dev",
  password: "dev-password-1",
  name: "Developer",
};

/** A migrated PGlite database seeded with the two centers and the developer. */
export async function createFixture(): Promise<Fixture> {
  const db = await createTestDb();
  const auth = createAuth(db, { withNextCookies: false });
  const { miamiId, seoufId, developerId } = await seed(db, auth, { developer: DEVELOPER });
  const developer = await loadActor(db, developerId);
  if (!developer) throw new Error("fixture developer failed to load");
  return { db, auth, miamiId, seoufId, developer };
}

function centerIdOf(fx: Fixture, center: "miami" | "seouf" | null | undefined): string | null {
  if (!center) return null;
  return center === "miami" ? fx.miamiId : fx.seoufId;
}

/** Inserts a permission set with exactly `permissions` (no write-implies-view added); returns its id. */
export async function makePermissionSet(
  fx: Fixture,
  input: { center: "miami" | "seouf" | null; name: string; permissions: Permission[] },
): Promise<string> {
  const [row] = await fx.db
    .insert(permissionSets)
    .values({ centerId: centerIdOf(fx, input.center), name: input.name, permissions: input.permissions })
    .returning({ id: permissionSets.id });
  return row.id;
}

export type MakeActorInput = {
  role: Role;
  center?: "miami" | "seouf";
  username: string;
  /** Staff only: put in a new set named `set-<username>` of the actor's branch. */
  permissions?: Permission[];
  /** Links an existing set (see `makePermissionSet`). */
  permissionSetId?: string;
};

/** Creates a login (password "secret123"), links its permission set and returns its actor. */
export async function makeActor(fx: Fixture, input: MakeActorInput): Promise<Actor> {
  const centerId = centerIdOf(fx, input.center);
  const { id } = await createAuthUser(fx.auth, {
    username: input.username,
    password: "secret123",
    name: input.username,
    role: input.role,
    centerId,
  });
  let setId = input.permissionSetId;
  if (input.permissions?.length) {
    if (input.role !== "staff") throw new Error(`makeActor: only staff hold permissions (${input.username})`);
    if (setId) throw new Error(`makeActor: give permissions or permissionSetId, not both (${input.username})`);
    setId = await makePermissionSet(fx, {
      center: input.center ?? null,
      name: `set-${input.username}`,
      permissions: input.permissions,
    });
  }
  if (setId) await fx.db.update(user).set({ permissionSetId: setId }).where(eq(user.id, id));
  const actor = await loadActor(fx.db, id);
  if (!actor) throw new Error(`actor ${input.username} failed to load`);
  return actor;
}
