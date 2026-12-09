import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "../helpers/test-db";
import { user } from "@/db/schema";
import { createAuth } from "@/server/auth-config";
import { withAllowedAuthPaths } from "@/server/auth-routes";
import { createAuthUser } from "@/server/auth-users";

const BASE = "http://localhost:3000";

function post(path: string, body: unknown, cookie?: string) {
  return new Request(BASE + path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: BASE,
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify(body),
  });
}

async function setup() {
  const db = await createTestDb();
  const auth = createAuth(db, { withNextCookies: false });
  return { db, auth, handler: withAllowedAuthPaths(auth.handler) };
}

/** "name=value; name2=value2" from a response's Set-Cookie headers. */
function cookieHeader(res: Response): string {
  return res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
}

/** Signs in through the UNGUARDED Better Auth handler (as the server action does in-process). */
async function signedInOwner(setupResult: Awaited<ReturnType<typeof setup>>) {
  const { auth } = setupResult;
  const { id } = await createAuthUser(auth, {
    username: "owner",
    password: "secret123",
    name: "المالك",
    role: "owner",
    centerId: null,
  });
  const res = await auth.handler(
    post("/api/auth/sign-in/username", { username: "owner", password: "secret123" }),
  );
  expect(res.status).toBe(200);
  return { id, cookie: cookieHeader(res) };
}

describe("withAllowedAuthPaths", () => {
  it("returns 404 for sign-up and admin endpoints", async () => {
    const { handler } = await setup();
    const signUp = await handler(
      post("/api/auth/sign-up/email", {
        email: "someone@example.com",
        password: "secret123",
        name: "x",
        username: "xyz",
      }),
    );
    expect(signUp.status).toBe(404);

    const createUser = await handler(
      post("/api/auth/admin/create-user", {
        email: "someone@example.com",
        password: "secret123",
        name: "x",
        role: "owner",
      }),
    );
    expect(createUser.status).toBe(404);

    const listUsers = await handler(new Request(`${BASE}/api/auth/admin/list-users`));
    expect(listUsers.status).toBe(404);
  });

  it("returns 404 for HTTP username sign-in, without creating a session", async () => {
    const { auth, handler } = await setup();
    await createAuthUser(auth, {
      username: "owner",
      password: "secret123",
      name: "المالك",
      role: "owner",
      centerId: null,
    });
    const res = await handler(
      post("/api/auth/sign-in/username", { username: "owner", password: "secret123" }),
    );
    expect(res.status).toBe(404);
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("returns 404 for the is-username-available oracle", async () => {
    const { auth, handler } = await setup();
    await createAuthUser(auth, {
      username: "owner",
      password: "secret123",
      name: "المالك",
      role: "owner",
      centerId: null,
    });
    const res = await handler(post("/api/auth/is-username-available", { username: "owner" }));
    expect(res.status).toBe(404);
  });

  it("serves get-session for a signed-in user, and 404s their update-user / change-password", async () => {
    const ctx = await setup();
    const { db, handler } = ctx;
    const { id, cookie } = await signedInOwner(ctx);

    // The cookie really authenticates (so the 404s below are the guard, not a 401).
    const session = await handler(
      new Request(`${BASE}/api/auth/get-session`, { headers: { cookie } }),
    );
    expect(session.status).toBe(200);
    expect((await session.json())?.user?.id).toBe(id);

    const update = await handler(
      post("/api/auth/update-user", { name: "اسم جديد", username: "hacked" }, cookie),
    );
    expect(update.status).toBe(404);

    const changePassword = await handler(
      post(
        "/api/auth/change-password",
        { currentPassword: "secret123", newPassword: "changed123" },
        cookie,
      ),
    );
    expect(changePassword.status).toBe(404);

    const [row] = await db.select().from(user).where(eq(user.id, id));
    expect(row.name).toBe("المالك");
    expect(row.username).toBe("owner");
  });

  it("passes sign-out through to Better Auth", async () => {
    const ctx = await setup();
    const { handler } = ctx;
    const { cookie } = await signedInOwner(ctx);

    const res = await handler(post("/api/auth/sign-out", {}, cookie));
    expect(res.status).toBe(200);

    const session = await handler(
      new Request(`${BASE}/api/auth/get-session`, { headers: { cookie } }),
    );
    expect(await session.json()).toBeNull();
  });
});
