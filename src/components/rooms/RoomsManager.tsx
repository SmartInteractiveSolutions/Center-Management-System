"use client";

import { useActionState, useCallback, useEffect, useId, useState, useTransition } from "react";
import { createRoomAction, deleteRoomAction, updateRoomAction } from "@/app/[lang]/(admin)/admin/rooms/actions";
import { ConfirmDialog } from "@/components/forms/ConfirmDialog";
import { FieldError, fieldErrorId } from "@/components/forms/FieldError";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { useResultToast } from "@/components/forms/useResultToast";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useI18n } from "@/i18n/I18nProvider";
import { localName } from "@/i18n/local-name";
import type { ActionResult } from "@/lib/action-result";
import type { AreaRights } from "@/lib/permissions";
import type { RoomRow } from "@/server/setup/rooms";

type Values = { name: string; capacity: string };

function Field({
  id,
  name,
  label,
  hint,
  result,
  value,
  onChange,
  maxLength,
  inputMode,
}: {
  id: string;
  name: keyof Values;
  label: string;
  hint?: string;
  result: ActionResult<unknown> | null;
  value: string;
  onChange: (v: string) => void;
  maxLength: number;
  inputMode?: "numeric";
}) {
  const hasError = !!result && !result.ok && !!result.fieldErrors?.[name];
  const describedBy = [hasError ? fieldErrorId(name) : null, hint ? `${id}-hint` : null]
    .filter(Boolean)
    .join(" ");
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        name={name}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        required
        maxLength={maxLength}
        inputMode={inputMode}
        aria-invalid={hasError || undefined}
        aria-describedby={describedBy || undefined}
        autoComplete="off"
      />
      {hint && (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
      <FieldError result={result} name={name} />
    </div>
  );
}

/** Add (no `room`) or edit a room. `onDone` runs after a successful save. */
function RoomForm({ room, onDone, inline = false }: { room: RoomRow | null; onDone: () => void; inline?: boolean }) {
  const { t } = useI18n();
  const s = t.rooms;
  const uid = useId();
  const action = room ? updateRoomAction.bind(null, room.id) : createRoomAction;
  const [state, formAction] = useActionState<ActionResult<unknown> | null, FormData>(action, null);
  useResultToast(state);
  useEffect(() => {
    if (state?.ok) onDone();
  }, [state, onDone]);

  // Controlled, so a failed save keeps what was typed (React resets uncontrolled forms after an action).
  const [values, setValues] = useState<Values>({
    name: room?.name ?? "",
    capacity: room ? String(room.capacity) : "",
  });
  const bind = (name: keyof Values) => ({
    id: `${uid}-${name}`,
    name,
    value: values[name],
    result: state,
    onChange: (v: string) => setValues((prev) => ({ ...prev, [name]: v })),
  });

  return (
    <form action={formAction} className={inline ? "grid gap-4 sm:grid-cols-2" : "grid gap-4"}>
      <Field {...bind("name")} label={s.name} maxLength={80} />
      <Field {...bind("capacity")} label={s.capacity} hint={s.capacityHint} inputMode="numeric" maxLength={6} />
      {inline ? (
        <div className="flex items-end sm:col-span-2">
          <SubmitButton>{s.add}</SubmitButton>
        </div>
      ) : (
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              {t.forms.cancel}
            </Button>
          </DialogClose>
          <SubmitButton>{s.save}</SubmitButton>
        </DialogFooter>
      )}
    </form>
  );
}

function usedByText(s: ReturnType<typeof useI18n>["t"]["rooms"], count: number) {
  if (count === 0) return s.usedByNone;
  if (count === 1) return s.usedByOne;
  return s.usedBy.replace("{count}", String(count));
}

/** The rooms of the chosen branch (or all branches): list, inline add, edit dialog, delete confirm. */
export function RoomsManager({ rooms, canAdd, rights }: { rooms: RoomRow[]; canAdd: boolean; rights: AreaRights }) {
  const { t, locale } = useI18n();
  const s = t.rooms;
  const [editing, setEditing] = useState<RoomRow | null>(null);
  // Bumped after a successful add so the inline form remounts empty.
  const [addKey, setAddKey] = useState(0);
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pending, start] = useTransition();
  useResultToast(result);
  const closeEdit = useCallback(() => setEditing(null), []);
  const resetAdd = useCallback(() => setAddKey((k) => k + 1), []);

  const remove = (id: string) => start(async () => setResult(await deleteRoomAction(id)));
  const [before, after = ""] = s.deleteBody.split("{name}");

  return (
    <section aria-labelledby="rooms-heading" className="flex flex-col gap-4">
      <h1 id="rooms-heading" className="text-2xl font-black">
        {s.title}
      </h1>

      {rights.add &&
        (canAdd ? (
          <div className="rounded-xl bg-card p-4 ring-1 ring-foreground/10">
            <h2 className="mb-3 font-bold">{s.addTitle}</h2>
            <RoomForm key={addKey} room={null} onDone={resetAdd} inline />
          </div>
        ) : (
          <p className="rounded-xl bg-muted p-4 text-sm text-muted-foreground">{s.chooseBranch}</p>
        ))}

      {rooms.length === 0 ? (
        <p className="text-sm text-muted-foreground">{s.empty}</p>
      ) : (
        <ul className="grid gap-3">
          {rooms.map((room) => (
            <li
              key={room.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10"
            >
              <div className="min-w-0">
                <p className="font-bold">
                  <bdi>{room.name}</bdi>
                </p>
                {!canAdd && (
                  <p className="text-sm text-muted-foreground">
                    {s.branch}: <bdi>{localName({ name: room.centerName, nameEn: room.centerNameEn }, locale)}</bdi>
                  </p>
                )}
                <p className="text-sm text-muted-foreground">
                  {s.capacityValue.replace("{count}", String(room.capacity))} · {usedByText(s, room.groupCount)}
                </p>
                {room.groupCount > 0 && <p className="text-xs text-muted-foreground">{s.deleteBlocked}</p>}
              </div>
              <div className="flex flex-wrap gap-2">
                {rights.edit && (
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={`${s.edit}: ${room.name}`}
                    onClick={() => setEditing(room)}
                  >
                    {s.edit}
                  </Button>
                )}
                {!rights.delete ? null : room.groupCount > 0 ? (
                  <span title={s.deleteBlocked}>
                    <Button variant="destructive" size="sm" disabled aria-label={`${s.delete}: ${room.name}`}>
                      {s.delete}
                    </Button>
                  </span>
                ) : (
                  <ConfirmDialog
                    title={s.deleteTitle}
                    body={
                      <>
                        {before}
                        <bdi>{room.name}</bdi>
                        {after}
                      </>
                    }
                    confirmLabel={s.delete}
                    destructive
                    onConfirm={() => remove(room.id)}
                  >
                    <Button variant="destructive" size="sm" disabled={pending} aria-label={`${s.delete}: ${room.name}`}>
                      {s.delete}
                    </Button>
                  </ConfirmDialog>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      <Dialog open={rights.edit && editing !== null} onOpenChange={(open) => !open && closeEdit()}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{s.editTitle}</DialogTitle>
            <DialogDescription>{s.editDescription}</DialogDescription>
          </DialogHeader>
          {editing !== null && <RoomForm key={editing.id} room={editing} onDone={closeEdit} />}
        </DialogContent>
      </Dialog>
    </section>
  );
}
