"use server";

import { db } from "@/db/client";
import type { ActionResult } from "@/lib/action-result";
import { canManageBranches } from "@/lib/roles";
import { authorize, parseId, runAction, runQuery } from "@/server/guard";
import { createPhone, relinkPhone, removePhone, setPhoneEnabled, updatePhone } from "@/server/whatsapp/phones";
import { createSender, removeSender } from "@/server/whatsapp/senders";
import { wakeSenders } from "@/server/whatsapp/signal";

/** Makes the computer the page is open on a sender: its key is returned this once, for the desktop app. */
export async function createSenderAction(name: string): Promise<ActionResult<{ id: string; token: string }>> {
  return runAction(async () => {
    const { actor } = await authorize(canManageBranches);
    return createSender(db, actor, { name });
  });
}

export async function removeSenderAction(id: string): Promise<ActionResult> {
  return runAction(async () => {
    const { actor } = await authorize(canManageBranches);
    await removeSender(db, actor, parseId(id));
    wakeSenders();
  });
}

/** Asks the computers to check in now, so the page shows how things stand. Changes nothing. */
export async function wakeSendersAction(): Promise<ActionResult> {
  return runQuery(async () => {
    await authorize(canManageBranches);
    wakeSenders();
  });
}

export async function createPhoneAction(input: {
  centerId: string;
  senderId: string;
  label: string;
}): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const { actor } = await authorize(canManageBranches);
    const { centerId, senderId, label } = (input ?? {}) as Partial<typeof input>;
    const created = await createPhone(db, actor, { centerId, senderId, label });
    wakeSenders();
    return created;
  });
}

export async function relinkPhoneAction(id: string, senderId: string): Promise<ActionResult> {
  return runAction(async () => {
    const { actor } = await authorize(canManageBranches);
    await relinkPhone(db, actor, parseId(id), senderId);
    wakeSenders();
  });
}

export async function updatePhoneAction(
  id: string,
  input: { label: string; perDay: string; perMinute: string; fromMinute: number; toMinute: number },
): Promise<ActionResult> {
  return runAction(async () => {
    const { actor } = await authorize(canManageBranches);
    const { label, perDay, perMinute, fromMinute, toMinute } = (input ?? {}) as Partial<typeof input>;
    await updatePhone(db, actor, parseId(id), { label, perDay, perMinute, fromMinute, toMinute });
    wakeSenders();
  });
}

export async function setPhoneEnabledAction(id: string, enabled: boolean): Promise<ActionResult> {
  return runAction(async () => {
    const { actor } = await authorize(canManageBranches);
    await setPhoneEnabled(db, actor, parseId(id), enabled === true);
    wakeSenders();
  });
}

export async function removePhoneAction(id: string): Promise<ActionResult> {
  return runAction(async () => {
    const { actor } = await authorize(canManageBranches);
    await removePhone(db, actor, parseId(id));
    wakeSenders();
  });
}
