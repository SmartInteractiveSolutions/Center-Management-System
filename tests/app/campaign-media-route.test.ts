import { getPayloadFromClientToken } from "@vercel/blob/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PERMISSIONS } from "@/lib/permissions";
import type { Actor } from "@/server/actor";
import { createFixture, makeActor, type Fixture } from "../helpers/fixtures";

const h = vi.hoisted(() => ({ actor: null as Actor | null }));

vi.mock("server-only", () => ({}));
// The real route runs; only the request's session lookup is replaced.
vi.mock("@/server/session", () => ({ getActor: async () => h.actor }));

import { POST } from "@/app/api/campaigns/media/route";

// A made-up read-write token: client tokens are signed locally with it, nothing reaches Vercel.
const FAKE_TOKEN = "vercel_blob_rw_fakestore123_fakesecretonlyfortests0000";

const tokenRequest = (pathname: string, clientPayload: string | null) =>
  new Request("http://localhost/api/campaigns/media", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "blob.generate-client-token", payload: { pathname, clientPayload, multipart: false } }),
  });

let fx: Fixture;
let manager: Actor;
let staffAdd: Actor;
let staffView: Actor;
let student: Actor;
let fetchSpy: ReturnType<typeof vi.spyOn>;

beforeAll(async () => {
  fx = await createFixture();
  manager = await makeActor(fx, { role: "manager", center: "miami", username: "mgr1" });
  staffAdd = await makeActor(fx, { role: "staff", center: "miami", username: "sadd", permissions: ["campaigns.view", "campaigns.add"] });
  staffView = await makeActor(fx, {
    role: "staff",
    center: "miami",
    username: "sview",
    permissions: PERMISSIONS.filter((p) => p !== "campaigns.add"),
  });
  student = await makeActor(fx, { role: "student", center: "miami", username: "stud1" });
});

beforeEach(() => {
  vi.stubEnv("BLOB_READ_WRITE_TOKEN", FAKE_TOKEN);
  // Nothing here may reach the network.
  fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in tests"));
});

afterEach(() => {
  vi.unstubAllEnvs();
  fetchSpy.mockRestore();
});

describe("POST /api/campaigns/media", () => {
  it("is 404 for anyone who may not create campaigns: signed out, a student, staff without campaigns.add", async () => {
    for (const actor of [null, student, staffView]) {
      h.actor = actor;
      const res = await POST(tokenRequest("campaigns/a.png", JSON.stringify({ kind: "image" })));
      expect(res.status, actor?.username ?? "signed out").toBe(404);
      expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    }
  });

  it("is 503 blobNotConfigured without BLOB_READ_WRITE_TOKEN", async () => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "");
    h.actor = manager;
    const res = await POST(tokenRequest("campaigns/a.png", JSON.stringify({ kind: "image" })));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "blobNotConfigured" });
    // The builder's probe (an empty body) gets the same answer.
    const probe = await POST(new Request("http://localhost/api/campaigns/media", { method: "POST", body: "{}" }));
    expect(probe.status).toBe(503);
  });

  it("signs a client token with each kind's types and size, a random suffix, and no callback", async () => {
    h.actor = staffAdd;
    const MB = 1024 * 1024;
    const cases = [
      ["image", ["image/jpeg", "image/png", "image/webp"], 5 * MB],
      ["video", ["video/mp4"], 16 * MB],
      ["file", undefined, 50 * MB],
    ] as const;
    for (const [kind, types, max] of cases) {
      const res = await POST(tokenRequest(`campaigns/a-${kind}`, JSON.stringify({ kind })));
      expect(res.status, kind).toBe(200);
      const body = (await res.json()) as { type: string; clientToken: string };
      expect(body.type).toBe("blob.generate-client-token");
      const payload = getPayloadFromClientToken(body.clientToken);
      expect(payload.allowedContentTypes).toEqual(types);
      expect(payload.maximumSizeInBytes).toBe(max);
      expect(payload.addRandomSuffix).toBe(true);
      expect(payload.pathname).toBe(`campaigns/a-${kind}`);
      expect(payload.onUploadCompleted).toBeUndefined();
      expect(body.clientToken).not.toContain("fakesecretonlyfortests");
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("refuses an unknown kind, a path outside the campaigns folder, a bad body and the upload-completed event", async () => {
    h.actor = manager;
    expect((await POST(tokenRequest("campaigns/a.png", JSON.stringify({ kind: "sticker" })))).status).toBe(400);
    expect((await POST(tokenRequest("campaigns/a.png", null))).status).toBe(400);
    expect((await POST(tokenRequest("other/a.png", JSON.stringify({ kind: "image" })))).status).toBe(400);
    expect((await POST(new Request("http://localhost/api/campaigns/media", { method: "POST", body: "not json" }))).status).toBe(400);
    const completed = new Request("http://localhost/api/campaigns/media", {
      method: "POST",
      body: JSON.stringify({ type: "blob.upload-completed", payload: { blob: {}, tokenPayload: null } }),
    });
    expect((await POST(completed)).status).toBe(400);
  });
});
