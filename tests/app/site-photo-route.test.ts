import { beforeAll, describe, expect, it, vi } from "vitest";
import { deleteBranch } from "@/server/branches/deletion";
import { createTeacher, setTeacherActive } from "@/server/setup/teachers";
import { setTeacherPhoto } from "@/server/setup/teacher-photos";
import { sitePhotoUrl } from "@/lib/site-photo-url";
import { createFixture, type Fixture } from "../helpers/fixtures";
import { testScope } from "../helpers/scope";

const h = vi.hoisted(() => ({ fx: null as unknown as Fixture }));

vi.mock("server-only", () => ({}));
vi.mock("@/db/client", () => ({
  get db() {
    return h.fx.db;
  },
}));

import { GET } from "@/app/api/site/teacher-photos/[id]/route";

const png = () => {
  const b = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  return { bytes: b, size: b.byteLength };
};

const call = (id: string) =>
  GET(new Request(`http://localhost/api/site/teacher-photos/${id}`), { params: Promise.resolve({ id }) } as never);

let visible: string;
let hidden: string;
let inactive: string;
let noPhoto: string;
let deletedBranchTeacher: string;

beforeAll(async () => {
  h.fx = await createFixture();
  const fx = h.fx;
  const miami = await testScope(fx, fx.miamiId);
  const seouf = await testScope(fx, fx.seoufId);
  const mk = async (scope: typeof miami, name: string, show: boolean) =>
    (await createTeacher(fx.db, fx.developer, scope, { name, showOnWebsite: show, subjectIds: [] })).id;
  visible = await mk(miami, "ظاهر", true);
  hidden = await mk(miami, "مخفي", false);
  inactive = await mk(miami, "متوقف", true);
  noPhoto = await mk(miami, "بلا صورة", true);
  deletedBranchTeacher = await mk(seouf, "سيف", true);
  for (const [scope, id] of [[miami, visible], [miami, hidden], [miami, inactive], [seouf, deletedBranchTeacher]] as const) {
    await setTeacherPhoto(fx.db, fx.developer, scope, id, png());
  }
  await setTeacherActive(fx.db, fx.developer, miami, inactive, false);
  const name = (await fx.db.query.centers.findFirst({ where: (c, { eq }) => eq(c.id, fx.seoufId) }))!.name;
  await deleteBranch(fx.db, fx.developer, fx.seoufId, { confirmName: name });
});

describe("GET /api/site/teacher-photos/[id]", () => {
  it("serves a visible teacher's photo with public cache headers", async () => {
    const res = await call(visible);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/png");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Cache-Control")).toBe("public, max-age=300, s-maxage=300");
    expect(res.headers.get("Content-Disposition")).toBe("inline");
    expect((await res.arrayBuffer()).byteLength).toBe(png().bytes.byteLength);
  });

  it.each([
    ["hidden teacher", () => hidden],
    ["inactive teacher", () => inactive],
    ["deleted branch's teacher", () => deletedBranchTeacher],
    ["malformed id", () => "x"],
    ["teacher without a photo", () => noPhoto],
  ])("404s for %s, no-store and empty", async (_n, id) => {
    const res = await call(id());
    expect(res.status).toBe(404);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.text()).toBe("");
  });
});

describe("sitePhotoUrl", () => {
  it("builds the versioned url or null", () => {
    expect(sitePhotoUrl({ id: "abc", photoVersion: 123 })).toBe("/api/site/teacher-photos/abc?v=123");
    expect(sitePhotoUrl({ id: "abc", photoVersion: null })).toBeNull();
  });
});
