import { describe, expect, it } from "vitest";
import { ALLOWED_AUTH_PATHS, isAllowedAuthPath } from "@/server/auth-routes";

describe("isAllowedAuthPath (allowlist)", () => {
  it("allows exactly get-session, sign-out and ok", () => {
    expect([...ALLOWED_AUTH_PATHS].sort()).toEqual([
      "/api/auth/get-session",
      "/api/auth/ok",
      "/api/auth/sign-out",
    ]);
  });

  it.each(["/api/auth/get-session", "/api/auth/sign-out", "/api/auth/ok"])(
    "allows %s",
    (pathname) => {
      expect(isAllowedAuthPath(pathname)).toBe(true);
    },
  );

  it.each([
    "/api/auth/get-session/",
    "/api/auth/Get-Session",
    "/api/auth//get-session",
    "/api/auth/%67et-session",
    "/api/auth/SIGN-OUT/",
    "/api/auth/OK",
  ])("allows the non-canonical variant %s (Better Auth itself 404s it if unknown)", (pathname) => {
    expect(isAllowedAuthPath(pathname)).toBe(true);
  });

  it.each([
    // Login goes through the server action, never HTTP.
    "/api/auth/sign-in/username",
    "/api/auth/sign-in/email",
    "/api/auth/sign-in/social",
    // Public sign-up.
    "/api/auth/sign-up/email",
    // Admin plugin endpoints (server code calls them directly).
    "/api/auth/admin/list-users",
    "/api/auth/admin/create-user",
    "/api/auth/admin/set-role",
    // Username enumeration oracle.
    "/api/auth/is-username-available",
    // Self-service account changes.
    "/api/auth/change-password",
    "/api/auth/update-user",
    "/api/auth/change-email",
    "/api/auth/delete-user",
    "/api/auth/delete-user/callback",
    "/api/auth/list-sessions",
    "/api/auth/revoke-sessions",
    "/api/auth/reset-password",
    "/api/auth/request-password-reset",
    // Anything unknown, the bare prefix and look-alikes.
    "/api/auth",
    "/api/auth/",
    "/api/auth/whatever",
    "/api/auth/get-session/extra",
    "/api/auth/get-sessions",
    "/api/auth/sign-out-all",
    "/api/auth/oks",
  ])("blocks %s", (pathname) => {
    expect(isAllowedAuthPath(pathname)).toBe(false);
  });

  it.each([
    "/api/auth/Sign-In/username",
    "/api/auth//sign-in/username",
    "/api/auth/%73ign-in/username",
    "/api/auth/Sign-Up/email",
    "/api/auth/%61dmin/create-user",
    "/api/auth/admin%2Fcreate-user",
    "/api/auth/IS-USERNAME-AVAILABLE",
    "/api/auth/is-username-available/",
    "/api/auth/%69s-username-available",
    "/api/auth/Update-User",
    "/api/auth//change-email",
    "/api/auth/change-password/",
    "/api/auth/get-session%2F..%2Fsign-in%2Fusername",
    "/api/auth/%E0%A4%A",
  ])("blocks the non-canonical variant %s", (pathname) => {
    expect(isAllowedAuthPath(pathname)).toBe(false);
  });
});
