import { whatsappPhones, whatsappSenders } from "@/db/schema";
import type { Fixture } from "./fixtures";

/** A computer that sends, last heard of at `seenAt`. */
export async function makeSender(fx: Fixture, name = "Front desk", seenAt: Date | null = new Date()): Promise<string> {
  const [row] = await fx.db
    .insert(whatsappSenders)
    .values({ name, tokenHash: `hash-${crypto.randomUUID()}`, lastSeenAt: seenAt })
    .returning({ id: whatsappSenders.id });
  return row.id;
}

/** When every test phone was linked: the link its computer reports on. */
export const LINKED_AT = new Date("2026-12-01T08:00:00.000Z");

/** A linked phone that may send at any hour, unless told otherwise. */
export async function makePhone(
  fx: Fixture,
  centerId: string,
  senderId: string,
  over: Partial<typeof whatsappPhones.$inferInsert> = {},
): Promise<string> {
  const [row] = await fx.db
    .insert(whatsappPhones)
    .values({
      centerId,
      senderId,
      label: "Phone",
      mobile: `2010${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`,
      state: "connected",
      linkUntil: LINKED_AT,
      fromMinute: 0,
      toMinute: 1440,
      ...over,
    })
    .returning({ id: whatsappPhones.id });
  return row.id;
}
