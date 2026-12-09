"use server";

import { db } from "@/db/client";
import type { ActionResult } from "@/lib/action-result";
import { authorize, parseId, runAction } from "@/server/guard";
import { createRoom, deleteRoom, updateRoom } from "@/server/setup/rooms";

/** A text field of the form, or undefined when it is missing or not text. */
function text(form: FormData, name: string): string | undefined {
  const v = form.get(name);
  return typeof v === "string" ? v : undefined;
}

function roomFields(form: FormData) {
  return { name: text(form, "name"), capacity: text(form, "capacity") };
}

export async function createRoomAction(
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const { actor, scope } = await authorize("settings.manage");
    return createRoom(db, actor, scope, roomFields(form));
  });
}

export async function updateRoomAction(
  id: string,
  _prev: ActionResult<unknown> | null,
  form: FormData,
): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("settings.manage");
    await updateRoom(db, actor, scope, parseId(id), roomFields(form));
  });
}

export async function deleteRoomAction(id: string): Promise<ActionResult> {
  return runAction(async () => {
    const { actor, scope } = await authorize("settings.manage");
    await deleteRoom(db, actor, scope, parseId(id));
  });
}
