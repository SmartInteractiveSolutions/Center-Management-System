import type { Metadata } from "next";
import { Suspense } from "react";
import { AdminNotFound } from "@/components/AdminNotFound";
import { RoomsManager } from "@/components/rooms/RoomsManager";
import { db } from "@/db/client";
import { DEFAULT_LOCALE, isLocale } from "@/i18n/config";
import { getDictionary } from "@/i18n/get-dictionary";
import { areaRights } from "@/lib/permissions";
import { guardPage } from "@/server/guard";
import { listRooms } from "@/server/setup/rooms";

export async function generateMetadata({
  params,
}: Pick<PageProps<"/[lang]/admin/rooms">, "params">): Promise<Metadata> {
  const { lang } = await params;
  const dict = await getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE);
  return { title: dict.meta.titles.rooms };
}

/** Rooms of the chosen branch, with their capacity. Guards itself (see layout). */
export default function RoomsPage() {
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-5 md:px-8 md:py-8">
      <Suspense fallback={<div aria-hidden className="min-h-64" />}>
        <Rooms />
      </Suspense>
    </div>
  );
}

async function Rooms() {
  const guard = await guardPage("rooms.view");
  if (!guard) return <AdminNotFound />;
  const rooms = await listRooms(db, guard.actor, guard.scope);
  return <RoomsManager rooms={rooms} canAdd={guard.scope.kind === "one"} rights={areaRights(guard.actor, "rooms")} />;
}
