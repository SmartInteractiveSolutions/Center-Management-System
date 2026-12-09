import { userPermissions } from "@/db/schema";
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

export type MakeActorInput = {
  role: Role;
  center?: "miami" | "seouf";
  username: string;
  permissions?: Permission[];
};

/** Creates a login (password "secret123"), grants permissions and returns its actor. */
export async function makeActor(fx: Fixture, input: MakeActorInput): Promise<Actor> {
  const centerId = input.center ? (input.center === "miami" ? fx.miamiId : fx.seoufId) : null;
  const { id } = await createAuthUser(fx.auth, {
    username: input.username,
    password: "secret123",
    name: input.username,
    role: input.role,
    centerId,
  });
  if (input.permissions?.length) {
    await fx.db
      .insert(userPermissions)
      .values(input.permissions.map((permission) => ({ userId: id, permission })));
  }
  const actor = await loadActor(fx.db, id);
  if (!actor) throw new Error(`actor ${input.username} failed to load`);
  return actor;
}
