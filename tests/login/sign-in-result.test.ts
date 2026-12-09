import { describe, expect, it } from "vitest";
import { APIError } from "better-auth/api";
import { DrizzleQueryError } from "drizzle-orm/errors";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";
import {
  LoginThrottledError,
  SIGN_IN_ERROR_CODES,
  classifySignInError,
  loginMethodFor,
  mapSignInError,
  signInErrorCode,
  type SignInFailure,
} from "@/lib/sign-in-result";

describe("sign-in outcome mapping", () => {
  it("maps BANNED_USER to the suspended code", () => {
    const err = new APIError("FORBIDDEN", { code: "BANNED_USER", message: "You have been banned" });
    expect(classifySignInError(err)).toBe("banned");
    expect(mapSignInError(err)).toBe("suspended");
  });

  it("maps invalid credentials to the invalid code", () => {
    const err = new APIError("UNAUTHORIZED", {
      code: "INVALID_USERNAME_OR_PASSWORD",
      message: "Invalid username or password",
    });
    expect(classifySignInError(err)).toBe("invalid");
    expect(mapSignInError(err)).toBe("invalid");
  });

  it("maps the email path's invalid credentials to the invalid code", () => {
    const err = new APIError("UNAUTHORIZED", {
      code: "INVALID_EMAIL_OR_PASSWORD",
      message: "Invalid email or password",
    });
    expect(classifySignInError(err)).toBe("invalid");
    expect(mapSignInError(err)).toBe("invalid");
  });

  it("maps other 4xx API errors (bad input) to the invalid code", () => {
    for (const err of [
      new APIError("BAD_REQUEST", { code: "INVALID_EMAIL", message: "Invalid email" }),
      new APIError("UNPROCESSABLE_ENTITY", { code: "INVALID_USERNAME", message: "Invalid" }),
    ]) {
      expect(classifySignInError(err)).toBe("invalid");
      expect(mapSignInError(err)).toBe("invalid");
    }
  });

  it("maps a 5xx API error to the unavailable code, never invalid", () => {
    for (const err of [
      new APIError("INTERNAL_SERVER_ERROR", {
        code: "FAILED_TO_CREATE_SESSION",
        message: "Failed to create session",
      }),
      new APIError("SERVICE_UNAVAILABLE", { message: "down" }),
    ]) {
      expect(classifySignInError(err)).toBe("unavailable");
      expect(mapSignInError(err)).toBe("unavailable");
    }
  });

  // Better Auth 1.7.30's signInEmail throws FAILED_TO_CREATE_SESSION as a 401 (the
  // username path uses a 500); it is still a server-side failure, not a wrong password.
  it("maps FAILED_TO_CREATE_SESSION to unavailable whatever its status", () => {
    const err = new APIError("UNAUTHORIZED", {
      code: "FAILED_TO_CREATE_SESSION",
      message: "Failed to create session",
    });
    expect(classifySignInError(err)).toBe("unavailable");
    expect(mapSignInError(err)).toBe("unavailable");
  });

  it("maps a connection / unknown (non-API) error to the unavailable code", () => {
    const connection = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    const query = new DrizzleQueryError("select 1", [], new Error("terminating connection"));
    for (const err of [connection, query, "boom", undefined]) {
      expect(classifySignInError(err)).toBe("unavailable");
      expect(mapSignInError(err)).toBe("unavailable");
    }
  });

  it("maps a throttled attempt to the throttled code", () => {
    const err = new LoginThrottledError();
    expect(classifySignInError(err)).toBe("throttled");
    expect(mapSignInError(err)).toBe("throttled");
  });
});

describe("signInErrorCode", () => {
  it("maps each failure outcome to the code of its old message", () => {
    // INVALID_CREDENTIALS -> invalid, ACCOUNT_SUSPENDED -> suspended,
    // SERVER_UNAVAILABLE -> unavailable, TOO_MANY_ATTEMPTS -> throttled
    expect(signInErrorCode("invalid")).toBe("invalid");
    expect(signInErrorCode("banned")).toBe("suspended");
    expect(signInErrorCode("unavailable")).toBe("unavailable");
    expect(signInErrorCode("throttled")).toBe("throttled");
  });

  it("maps an unknown failure to invalid", () => {
    expect(signInErrorCode("nope" as SignInFailure)).toBe("invalid");
    expect(signInErrorCode(undefined as unknown as SignInFailure)).toBe("invalid");
  });

  it("lists exactly the four codes", () => {
    expect([...SIGN_IN_ERROR_CODES].sort()).toEqual(
      ["invalid", "suspended", "throttled", "unavailable"].sort(),
    );
  });
});

describe("sign-in error messages in the dictionaries", () => {
  it("both dictionaries have a message for every code", () => {
    for (const dict of [ar, en]) {
      const errors = (dict.client as { login?: { errors?: Record<string, unknown> } }).login
        ?.errors;
      for (const code of SIGN_IN_ERROR_CODES) {
        expect(typeof errors?.[code], code).toBe("string");
        expect((errors?.[code] as string).trim().length, code).toBeGreaterThan(0);
      }
    }
  });

  it("keeps Stage 1's Arabic wording", () => {
    const errors = (ar.client as { login?: { errors?: Record<string, string> } }).login?.errors;
    expect(errors?.invalid).toBe("اسم المستخدم أو كلمة المرور غير صحيحة");
    expect(errors?.suspended).toBe("هذا الحساب موقوف");
    expect(errors?.unavailable).toBe("تعذّر الاتصال بالخادم، حاول مرة أخرى");
    expect(errors?.throttled).toBe("محاولات كثيرة، حاول مرة أخرى بعد قليل");
  });
});

describe("loginMethodFor", () => {
  it("routes an identifier containing @ to the email sign-in", () => {
    expect(loginMethodFor("dev@example.com")).toBe("email");
    expect(loginMethodFor("@")).toBe("email");
  });

  it("routes anything else to the username sign-in", () => {
    expect(loginMethodFor("ahmed.ali")).toBe("username");
    expect(loginMethodFor("staff_01")).toBe("username");
  });
});
