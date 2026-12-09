import { asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { centers, groups, rooms } from "@/db/schema";
import type { Db } from "@/db/types";
import { parseWholeNumber } from "@/lib/digits";
import { requirePermission } from "@/lib/permissions";
import type { Actor } from "../actor";
import { centerFilter, type CenterScope } from "../scope";
import { parseInput } from "../validate";
import { NAME_MAX, createNamed, deleteNamed, nameFields, updateNamed } from "./named-items";

export type RoomRow = {
  id: string;
  centerId: string;
  centerName: string;
  centerNameEn: string | null;
  name: string;
  capacity: number;
  groupCount: number;
};

export const CAPACITY = { min: 1, max: 500 } as const;

const capacity = z
  .union([z.string(), z.number()], "invalidNumber")
  .transform((v, ctx) => {
    const n = typeof v === "number" ? v : parseWholeNumber(v);
    if (n === null || !Number.isInteger(n)) {
      ctx.addIssue({ code: "custom", message: "invalidNumber" });
      return z.NEVER;
    }
    if (n < CAPACITY.min || n > CAPACITY.max) {
      ctx.addIssue({ code: "custom", message: "capacityRange" });
      return z.NEVER;
    }
    return n;
  });

const schema = z.object({ name: nameFields.name, capacity });

const parse = (input: unknown) => parseInput(schema, input, { maxLengths: NAME_MAX });

const CONFIG = {
  table: rooms,
  entity: "room",
  area: "rooms",
  errors: {
    rooms_center_name_unique: { code: "duplicateName", field: "name" },
    rooms_name_check: { code: "required", field: "name" },
    rooms_capacity_check: { code: "capacityRange", field: "capacity" },
    groups_room_fk: { code: "roomInUse" },
  },
} as const;

/** The rooms in scope, by branch name then room name, with how many active groups use each. */
export async function listRooms(db: Db, actor: Actor, scope: CenterScope): Promise<RoomRow[]> {
  requirePermission(actor, "rooms.view");
  return db
    .select({
      id: rooms.id,
      centerId: rooms.centerId,
      centerName: centers.name,
      centerNameEn: centers.nameEn,
      name: rooms.name,
      capacity: rooms.capacity,
      groupCount: sql<number>`(
        select count(*)::int from ${groups}
        where ${groups.roomId} = ${rooms.id} and ${groups.centerId} = ${rooms.centerId} and ${groups.active}
      )`,
    })
    .from(rooms)
    .innerJoin(centers, eq(centers.id, rooms.centerId))
    .where(centerFilter(rooms.centerId, scope))
    .orderBy(asc(centers.name), asc(rooms.name));
}

/** Whether the actor's scope has any room. A yes/no only, so it needs no permission. */
export async function scopeHasRooms(db: Db, scope: CenterScope): Promise<boolean> {
  const [row] = await db.select({ id: rooms.id }).from(rooms).where(centerFilter(rooms.centerId, scope)).limit(1);
  return !!row;
}

export async function createRoom(db: Db, actor: Actor, scope: CenterScope, input: unknown): Promise<{ id: string }> {
  requirePermission(actor, "rooms.add");
  return createNamed(db, actor, scope, CONFIG, parse(input));
}

export async function updateRoom(db: Db, actor: Actor, scope: CenterScope, id: string, input: unknown): Promise<void> {
  requirePermission(actor, "rooms.edit");
  return updateNamed(db, actor, scope, CONFIG, id, parse(input));
}

export async function deleteRoom(db: Db, actor: Actor, scope: CenterScope, id: string): Promise<void> {
  return deleteNamed(db, actor, scope, CONFIG, id);
}
