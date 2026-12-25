import { beforeEach, describe, expect, it, vi } from "vitest";
import { ValidationError } from "@/lib/errors";

// The real action and `runAction` run; the session and the campaign services are replaced.
const h = vi.hoisted(() => ({
  createCampaign: vi.fn(),
  startCampaign: vi.fn(),
  logServerError: vi.fn(),
  wakeSenders: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/server/whatsapp/signal", () => ({ wakeSenders: h.wakeSenders }));
vi.mock("next/navigation", () => ({ unstable_rethrow: () => {} }));
vi.mock("@/db/client", () => ({ db: { fake: "db" } }));
vi.mock("@/server/log", () => ({ logServerError: h.logServerError }));
vi.mock("@/server/session", () => ({
  getActor: async () => ({ userId: "u1", role: "owner", centerId: null, permissions: new Set() }),
  getCenterScope: async () => ({ kind: "one", centerId: CENTER }),
  requireArea: async () => null,
}));
vi.mock("@/server/campaigns/campaigns", () => ({
  createCampaign: h.createCampaign,
  startCampaign: h.startCampaign,
  cancelCampaign: vi.fn(),
  deleteCampaign: vi.fn(),
  nudgeCampaign: vi.fn(),
  pauseCampaign: vi.fn(),
  resendFailed: vi.fn(),
  sendTestMessage: vi.fn(),
  setCampaignPhones: vi.fn(),
  testResult: vi.fn(),
}));

import { createCampaignAction } from "@/app/[lang]/(admin)/admin/campaigns/actions";

const CENTER = "6f1c2b3a-4d5e-4f60-8a7b-1c2d3e4f5a6b";
const ID = "11111111-1111-4111-8111-111111111111";

const input = {
  centerId: CENTER,
  name: "عروض",
  message: "أهلاً",
  recipients: [{ mobile: "01012345678", name: null }],
  attachments: [],
  phones: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  h.createCampaign.mockResolvedValue({ id: ID });
  h.startCampaign.mockResolvedValue(undefined);
});

describe("createCampaignAction", () => {
  it("passes the builder's branch to the service", async () => {
    expect(await createCampaignAction(input, false)).toEqual({ ok: true, data: { id: ID, startError: null } });
    expect(h.createCampaign.mock.calls[0][3]).toMatchObject({ centerId: CENTER, name: "عروض" });
    expect(h.startCampaign).not.toHaveBeenCalled();
    expect(h.wakeSenders).not.toHaveBeenCalled();
  });

  it("wakes the sending computers once the campaign has started", async () => {
    await createCampaignAction(input, true);
    expect(h.wakeSenders).toHaveBeenCalledTimes(1);
  });

  it("a coded start error comes back as startError with the saved draft's id", async () => {
    h.startCampaign.mockRejectedValue(new ValidationError("whatsAppNotConnected"));
    expect(await createCampaignAction(input, true)).toEqual({
      ok: true,
      data: { id: ID, startError: { code: "whatsAppNotConnected" } },
    });
  });

  it("any other start error is logged and comes back as a generic startError, so a retry doesn't save it twice", async () => {
    h.startCampaign.mockRejectedValue(new Error("connection reset"));
    expect(await createCampaignAction(input, true)).toEqual({ ok: true, data: { id: ID, startError: { code: "unknown" } } });
    expect(h.createCampaign).toHaveBeenCalledTimes(1);
    expect(h.logServerError).toHaveBeenCalledTimes(1);
  });

  it("a failed save is still a failed action", async () => {
    h.createCampaign.mockRejectedValue(new Error("db down"));
    expect(await createCampaignAction(input, true)).toEqual({ ok: false, error: { code: "unknown" } });
    expect(h.startCampaign).not.toHaveBeenCalled();
  });
});
