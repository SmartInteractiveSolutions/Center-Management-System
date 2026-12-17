"use server";

import { db } from "@/db/client";
import type { ActionResult } from "@/lib/action-result";
import { AppError, type ErrorPayload } from "@/lib/errors";
import { canAny } from "@/lib/permissions";
import { authorize, parseId, runAction, runQuery } from "@/server/guard";
import { logServerError } from "@/server/log";
import {
  cancelCampaign,
  createCampaign,
  deleteCampaign,
  nudgeCampaign,
  pauseCampaign,
  resendFailed,
  sendTestMessage,
  startCampaign,
} from "@/server/campaigns/campaigns";

type AttachmentInput = { url: string; kind: string; mimetype: string; fileName: string };

export type CampaignDraftInput = {
  /** The branch the builder was opened for: it must still be the switcher's branch. */
  centerId: string;
  name: string;
  message: string;
  recipients: { mobile: string; name: string | null }[];
  /** Up to 5, in sending order. */
  attachments: AttachmentInput[];
};

/**
 * Saves the campaign as a draft; with `start`, starts it straight away (two steps, two log
 * rows). The draft is saved even when starting fails, whatever the failure: `startError` says
 * why (`unknown` for an unexpected one, which is logged), so the browser opens the draft rather
 * than offering to save it twice.
 */
export async function createCampaignAction(
  input: CampaignDraftInput,
  start: boolean,
): Promise<ActionResult<{ id: string; startError: ErrorPayload | null }>> {
  return runAction(async () => {
    const { actor, scope } = await authorize("campaigns.add");
    const obj = (typeof input === "object" && input !== null ? input : {}) as Partial<CampaignDraftInput>;
    const created = await createCampaign(db, actor, scope, {
      centerId: obj.centerId,
      name: obj.name,
      message: obj.message,
      recipients: obj.recipients,
      attachments: obj.attachments ?? [],
    });
    let startError: ErrorPayload | null = null;
    if (start === true) {
      try {
        await startCampaign(db, actor, scope, created.id);
      } catch (err) {
        if (err instanceof AppError) {
          startError = err.payload;
        } else {
          logServerError("campaign start", err);
          startError = { code: "unknown" };
        }
      }
    }
    return { id: created.id, startError };
  });
}

/** One test message to a number. Sends, but changes nothing on the page. */
export async function sendTestMessageAction(input: {
  centerId: string;
  mobile: string;
  message: string;
  attachments: AttachmentInput[];
}): Promise<ActionResult> {
  return runQuery(async () => {
    const { actor, scope } = await authorize("campaigns.add");
    const obj = (typeof input === "object" && input !== null ? input : {}) as Partial<typeof input>;
    await sendTestMessage(db, actor, scope, {
      centerId: typeof obj.centerId === "string" ? obj.centerId : "",
      mobile: obj.mobile,
      message: obj.message,
      attachments: obj.attachments ?? [],
    });
  });
}

/** Starts a draft or resumes a paused campaign (the service checks add or edit by state). */
export async function startCampaignAction(id: string): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize((a) => canAny(a, ["campaigns.add", "campaigns.edit"]));
    await startCampaign(db, actor, scope, parseId(id));
  });
}

/** Sends again to the numbers WhatsApp refused, or (`unclear`: how many the person was shown) to those that may have got it. */
export async function resendFailedAction(id: string, unclear: number | null): Promise<ActionResult<{ count: number }>> {
  return runAction(async () => {
    const { actor, scope } = await authorize("campaigns.edit");
    return resendFailed(db, actor, scope, parseId(id), unclear === null ? { unclear: false } : { unclear: true, expected: unclear });
  });
}

export async function pauseCampaignAction(id: string): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("campaigns.edit");
    await pauseCampaign(db, actor, scope, parseId(id));
  });
}

export async function cancelCampaignAction(id: string): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("campaigns.edit");
    await cancelCampaign(db, actor, scope, parseId(id));
  });
}

export async function deleteCampaignAction(id: string): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("campaigns.delete");
    await deleteCampaign(db, actor, scope, parseId(id));
  });
}

/** The open campaign page's nudge to the worker. Read-only: never revalidates. */
export async function nudgeCampaignAction(id: string): Promise<ActionResult> {
  return runQuery(async () => {
    const { actor, scope } = await authorize("campaigns.view");
    await nudgeCampaign(db, actor, scope, parseId(id));
  });
}
