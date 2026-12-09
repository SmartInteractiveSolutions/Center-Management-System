import { beforeEach, describe, expect, it } from "vitest";
import { createTestDb } from "../helpers/test-db";
import { loginAttempts } from "@/db/schema";
import type { Db } from "@/db/types";
import {
  LOGIN_THROTTLE,
  clearLoginFailures,
  clientIpFrom,
  isLoginThrottled,
  recordLoginFailure,
} from "@/server/login-throttle";

const MINUTE = 60 * 1000;

describe("clientIpFrom", () => {
  it("takes the first x-forwarded-for value", () => {
    expect(clientIpFrom(new Headers({ "x-forwarded-for": " 203.0.113.7 , 10.0.0.1" }))).toBe(
      "203.0.113.7",
    );
  });

  it("falls back to x-real-ip, then 'unknown'", () => {
    expect(clientIpFrom(new Headers({ "x-real-ip": "198.51.100.2" }))).toBe("198.51.100.2");
    expect(clientIpFrom(new Headers({ "x-forwarded-for": " , ", "x-real-ip": " " }))).toBe(
      "unknown",
    );
    expect(clientIpFrom(new Headers())).toBe("unknown");
  });
});

describe("login throttle", () => {
  let db: Db;
  const now = new Date("2026-12-07T12:00:00Z");
  const at = (minutesAgo: number) => new Date(now.getTime() - minutesAgo * MINUTE);

  beforeEach(async () => {
    db = await createTestDb();
  });

  it("uses 5 per username / 20 per IP over 15 minutes", () => {
    expect(LOGIN_THROTTLE).toEqual({ windowMs: 15 * MINUTE, maxPerUsername: 5, maxPerIp: 20 });
  });

  it("throttles a username after 5 failures, case-insensitively, from any IP", async () => {
    for (let i = 0; i < 4; i++) {
      await recordLoginFailure(db, { username: "Owner", ip: `10.0.0.${i}` }, at(1));
    }
    expect(await isLoginThrottled(db, { username: "owner", ip: "10.9.9.9" }, now)).toBe(false);
    await recordLoginFailure(db, { username: " OWNER ", ip: "10.0.0.9" }, at(1));
    expect(await isLoginThrottled(db, { username: "owner", ip: "10.9.9.9" }, now)).toBe(true);
    // Another username from a fresh IP is unaffected.
    expect(await isLoginThrottled(db, { username: "manager", ip: "10.9.9.9" }, now)).toBe(false);
  });

  it("throttles an IP after 20 failures across usernames", async () => {
    for (let i = 0; i < 19; i++) {
      await recordLoginFailure(db, { username: `user${i}`, ip: "203.0.113.7" }, at(2));
    }
    expect(await isLoginThrottled(db, { username: "fresh", ip: "203.0.113.7" }, now)).toBe(false);
    await recordLoginFailure(db, { username: "user19", ip: "203.0.113.7" }, at(2));
    expect(await isLoginThrottled(db, { username: "fresh", ip: "203.0.113.7" }, now)).toBe(true);
    expect(await isLoginThrottled(db, { username: "fresh", ip: "203.0.113.8" }, now)).toBe(false);
  });

  it("ignores failures older than the window", async () => {
    for (let i = 0; i < 5; i++) {
      await recordLoginFailure(db, { username: "owner", ip: "10.0.0.1" }, at(16));
    }
    expect(await isLoginThrottled(db, { username: "owner", ip: "10.0.0.1" }, now)).toBe(false);
  });

  it("clears a username's failures (on success) but keeps the IP's", async () => {
    for (let i = 0; i < 5; i++) {
      await recordLoginFailure(db, { username: "owner", ip: "10.0.0.1" }, at(1));
    }
    await clearLoginFailures(db, " Owner ");
    expect(await isLoginThrottled(db, { username: "owner", ip: "10.0.0.2" }, now)).toBe(false);
    const ipRows = (await db.select().from(loginAttempts)).filter((r) => r.key.startsWith("ip:"));
    expect(ipRows).toHaveLength(5);
  });

  it("prunes rows older than the window when recording a failure", async () => {
    await recordLoginFailure(db, { username: "old", ip: "10.0.0.1" }, at(30));
    expect(await db.select().from(loginAttempts)).toHaveLength(2);
    await recordLoginFailure(db, { username: "new", ip: "10.0.0.2" }, now);
    const keys = (await db.select().from(loginAttempts)).map((r) => r.key).sort();
    expect(keys).toEqual(["ip:10.0.0.2", "user:new"]);
  });
});
