import { normalizeUsername, type Role } from "@/lib/roles";
import type { Auth } from "./auth-config";

export type CreateAuthUserInput = {
  username: string;
  /**
   * A real login email (the developer's). Omit for everyone else: they get the
   * synthetic `syntheticEmail(username)`. Better Auth stores it lowercased.
   */
  email?: string;
  password: string;
  name: string;
  role: Role;
  centerId: string | null;
  phone?: string;
};

/** Domain of the synthetic emails; never a sign-in identifier (see `@/server/sign-in`). */
export const SYNTHETIC_EMAIL_DOMAIN = "users.saqr.local";

/** Synthetic email Better Auth requires. Never shown in the UI. */
export function syntheticEmail(normalizedUsername: string): string {
  return `${normalizedUsername}@${SYNTHETIC_EMAIL_DOMAIN}`;
}

/**
 * Creates a login account (user + credential password).
 *
 * Trusted server-side code: it performs NO permission checks. Callers (server
 * actions, the seed) must authorize the actor before calling it.
 *
 * Calls the admin plugin's `createUser` without request headers, which Better Auth
 * treats as a trusted server call (no session required). The HTTP route for it
 * (`/api/auth/admin/*`) is not on the route handler's allowlist, so it 404s.
 */
export async function createAuthUser(
  auth: Auth,
  input: CreateAuthUserInput,
): Promise<{ id: string }> {
  const username = normalizeUsername(input.username);
  const { user } = await auth.api.createUser({
    body: {
      email: input.email ?? syntheticEmail(username),
      password: input.password,
      name: input.name,
      role: input.role,
      data: {
        username,
        centerId: input.centerId,
        phone: input.phone ?? null,
      },
    },
  });
  return { id: user.id };
}
