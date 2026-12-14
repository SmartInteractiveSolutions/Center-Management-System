import { beforeEach, describe, expect, it, vi } from "vitest";

// «ابدأ الحصة» / «خد الغياب»: with Cache Components, Next keeps a visited page mounted (hidden
// by <Activity>) with its state. The busy state must be cleared after a successful open too,
// or the buttons are still disabled when the user comes back to the page.

vi.mock("server-only", () => ({}));
vi.mock("@/app/[lang]/(admin)/admin/attendance/actions", () => ({ openSessionAction: vi.fn() }));

import * as actions from "@/app/[lang]/(admin)/admin/attendance/actions";
import { openSessionAndGo } from "@/components/attendance/open-session";

const GROUP = "33333333-3333-4333-8333-333333333333";
const SESSION = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  vi.clearAllMocks();
});

function deps() {
  const calls: string[] = [];
  return {
    calls,
    setOpening: vi.fn((v: string | null) => calls.push(`opening:${v}`)),
    go: vi.fn((id: string) => calls.push(`go:${id}`)),
    fail: vi.fn(() => calls.push("fail")),
  };
}

describe("openSessionAndGo", () => {
  it("on success: busy, then goes to the take screen and clears the busy state", async () => {
    vi.mocked(actions.openSessionAction).mockResolvedValue({ ok: true, data: { sessionId: SESSION } });
    const d = deps();
    await openSessionAndGo(GROUP, d);
    expect(actions.openSessionAction).toHaveBeenCalledWith(GROUP);
    expect(d.calls).toEqual([`opening:${GROUP}`, `go:${SESSION}`, "opening:null"]);
    expect(d.fail).not.toHaveBeenCalled();
  });

  it("on a refusal: clears the busy state and reports the error", async () => {
    vi.mocked(actions.openSessionAction).mockResolvedValue({ ok: false, error: { code: "groupInactive" } });
    const d = deps();
    await openSessionAndGo(GROUP, d);
    expect(d.calls).toEqual([`opening:${GROUP}`, "opening:null", "fail"]);
    expect(d.fail).toHaveBeenCalledWith({ code: "groupInactive" });
    expect(d.go).not.toHaveBeenCalled();
  });

  it("when the action throws (offline): clears the busy state and reports unknown", async () => {
    vi.mocked(actions.openSessionAction).mockRejectedValue(new Error("offline"));
    const d = deps();
    await openSessionAndGo(GROUP, d);
    expect(d.calls).toEqual([`opening:${GROUP}`, "opening:null", "fail"]);
    expect(d.fail).toHaveBeenCalledWith({ code: "unknown" });
  });
});
