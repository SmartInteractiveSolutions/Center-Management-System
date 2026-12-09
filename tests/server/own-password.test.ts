import { beforeAll, describe, expect, it } from "vitest";
import { ValidationError } from "@/lib/errors";
import { changeOwnPassword } from "@/server/own-password";
import { createFixture, makeActor, type Fixture } from "../helpers/fixtures";

let fx: Fixture;

async function signedInHeaders(username: string, password: string): Promise<Headers> {
  const { headers } = await fx.auth.api.signInUsername({
    body: { username, password },
    returnHeaders: true,
  });
  const cookie = headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  return new Headers({ cookie });
}

beforeAll(async () => {
  fx = await createFixture();
});

describe("changeOwnPassword", () => {
  it("wrong current password", async () => {
    await makeActor(fx, { role: "manager", center: "miami", username: "pw.wrong" });
    const headers = await signedInHeaders("pw.wrong", "secret123");
    await expect(
      changeOwnPassword(fx.auth, headers, {
        currentPassword: "nope-nope",
        newPassword: "new-password-1",
        confirmPassword: "new-password-1",
      }),
    ).rejects.toMatchObject({ fieldErrors: { currentPassword: { code: "currentPasswordWrong" } } });
  });

  it("confirmation mismatch", async () => {
    await makeActor(fx, { role: "manager", center: "miami", username: "pw.mismatch" });
    const headers = await signedInHeaders("pw.mismatch", "secret123");
    await expect(
      changeOwnPassword(fx.auth, headers, {
        currentPassword: "secret123",
        newPassword: "new-password-1",
        confirmPassword: "different-1",
      }),
    ).rejects.toMatchObject({ fieldErrors: { confirmPassword: { code: "passwordMismatch" } } });
  });

  it("short new password", async () => {
    await makeActor(fx, { role: "manager", center: "miami", username: "pw.short" });
    const headers = await signedInHeaders("pw.short", "secret123");
    await expect(
      changeOwnPassword(fx.auth, headers, {
        currentPassword: "secret123",
        newPassword: "short",
        confirmPassword: "short",
      }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("a valid change signs in with the new password only", async () => {
    await makeActor(fx, { role: "manager", center: "miami", username: "pw.ok" });
    const headers = await signedInHeaders("pw.ok", "secret123");
    await changeOwnPassword(fx.auth, headers, {
      currentPassword: "secret123",
      newPassword: "new-password-1",
      confirmPassword: "new-password-1",
    });
    await expect(
      fx.auth.api.signInUsername({ body: { username: "pw.ok", password: "secret123" } }),
    ).rejects.toBeDefined();
    const ok = await fx.auth.api.signInUsername({
      body: { username: "pw.ok", password: "new-password-1" },
    });
    expect(ok.user.username).toBe("pw.ok");
  });
});
