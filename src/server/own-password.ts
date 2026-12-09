import { isAPIError } from "better-auth/api";
import { z } from "zod";
import { ForbiddenError, ValidationError } from "@/lib/errors";
import type { Auth } from "./auth-config";
import { parseInput } from "./validate";

const schema = z
  .object({
    currentPassword: z.string("required").min(1, "required").max(128, "invalid"),
    newPassword: z.string("passwordLength").min(8, "passwordLength").max(128, "passwordLength"),
    confirmPassword: z.string("passwordMismatch"),
  })
  .refine((v) => v.newPassword === v.confirmPassword, {
    path: ["confirmPassword"],
    message: "passwordMismatch",
  });

/**
 * Changes the signed-in user's own password and signs out their other sessions.
 * `headers` carry the session cookie; Better Auth verifies the current password.
 */
export async function changeOwnPassword(
  auth: Auth,
  headers: Headers,
  input: unknown,
): Promise<void> {
  const { currentPassword, newPassword } = parseInput(schema, input);
  try {
    await auth.api.changePassword({
      headers,
      body: { currentPassword, newPassword, revokeOtherSessions: true },
    });
  } catch (err) {
    if (isAPIError(err)) {
      if (err.body?.code === "INVALID_PASSWORD") {
        throw new ValidationError("invalid", {
          currentPassword: { code: "currentPasswordWrong" },
        });
      }
      if (err.statusCode === 401) throw new ForbiddenError();
    }
    throw err;
  }
}
