"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useId, useState, type ComponentProps } from "react";
import { createGroupAction, updateGroupAction } from "@/app/[lang]/(admin)/admin/groups/actions";
import { FieldError, fieldErrorId } from "@/components/forms/FieldError";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { useResultToast } from "@/components/forms/useResultToast";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { localizePath } from "@/i18n/config";
import { formatWeekday } from "@/i18n/format";
import { useI18n } from "@/i18n/I18nProvider";
import { localName } from "@/i18n/local-name";
import type { ActionResult } from "@/lib/action-result";
import { WEEK_ORDER } from "@/lib/schedule";
import type { GroupRow } from "@/server/setup/groups";

type Named = { id: string; name: string; nameEn: string | null };
export type GroupFormOptions = {
  levels: Named[];
  subjects: Named[];
  teachers: Named[];
  rooms: { id: string; name: string; capacity: number }[];
};

type RefField = "levelId" | "subjectId" | "teacherId" | "roomId";
type Values = { levelId: string; subjectId: string; teacherId: string; roomId: string; startTime: string; endTime: string; monthlyFee: string };

/** Piasters as the text a person types: "600" or "450.50". */
function feeText(piasters: number): string {
  return piasters % 100 === 0 ? String(piasters / 100) : (piasters / 100).toFixed(2);
}

const selectClass =
  "h-8 w-full min-w-0 rounded-lg border border-input bg-transparent px-2.5 text-base outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:bg-input/30 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40";

function hasFieldError(result: ActionResult<unknown> | null, name: string): boolean {
  return !!result && !result.ok && !!result.fieldErrors?.[name];
}

function Field({
  id,
  name,
  label,
  hint,
  result,
  children,
}: {
  id: string;
  name: string;
  label: string;
  hint?: string;
  result: ActionResult<unknown> | null;
  children: (aria: Pick<ComponentProps<"input">, "aria-invalid" | "aria-describedby">) => React.ReactNode;
}) {
  const err = hasFieldError(result, name);
  const describedBy = [err ? fieldErrorId(name) : null, hint ? `${id}-hint` : null].filter(Boolean).join(" ");
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children({ "aria-invalid": err || undefined, "aria-describedby": describedBy || undefined })}
      {hint && (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
      <FieldError result={result} name={name} />
    </div>
  );
}

/**
 * Add (no `group`) or edit a group. `options` are the pickers of the group's own branch
 * (chosen by the page on the server, never by this form).
 */
export function GroupForm({ group, options }: { group: GroupRow | null; options: GroupFormOptions }) {
  const { t, locale } = useI18n();
  const s = t.groups;
  const uid = useId();
  const router = useRouter();
  const action = group ? updateGroupAction.bind(null, group.id) : createGroupAction.bind(null, locale);
  const [state, formAction] = useActionState<ActionResult<unknown> | null, FormData>(action, null);
  useResultToast(state);
  const backHref = localizePath(locale, group ? `/admin/groups/${group.id}` : "/admin/groups");
  useEffect(() => {
    // Creating redirects on the server; editing returns to the group's page here.
    if (group && state?.ok) router.push(backHref);
  }, [group, state, router, backHref]);

  // Controlled, so a failed save keeps what was typed (React resets uncontrolled forms after an action).
  const [values, setValues] = useState<Values>({
    levelId: group?.level.id ?? "",
    subjectId: group?.subject.id ?? "",
    teacherId: group?.teacher.id ?? "",
    roomId: group?.room.id ?? "",
    startTime: group?.startTime ?? "",
    endTime: group?.endTime ?? "",
    monthlyFee: group ? feeText(group.monthlyFee) : "",
  });
  const [weekdays, setWeekdays] = useState<number[]>(group?.weekdays ?? []);
  const [showOnWebsite, setShowOnWebsite] = useState(group?.showOnWebsite ?? false);
  const set = (name: keyof Values) => (v: string) => setValues((prev) => ({ ...prev, [name]: v }));
  const toggleDay = (d: number, on: boolean) => setWeekdays((prev) => (on ? [...prev, d] : prev.filter((x) => x !== d)));

  const select = (name: RefField, label: string, items: { id: string; label: string }[]) => {
    const id = `${uid}-${name}`;
    return (
      <Field id={id} name={name} label={label} result={state}>
        {(aria) => (
          <select
            id={id}
            name={name}
            required
            value={values[name]}
            onChange={(e) => set(name)(e.target.value)}
            className={selectClass}
            {...aria}
          >
            <option value="" disabled>
              {s.choose}
            </option>
            {items.map((i) => (
              <option key={i.id} value={i.id}>
                {i.label}
              </option>
            ))}
          </select>
        )}
      </Field>
    );
  };
  const named = (xs: Named[]) => xs.map((x) => ({ id: x.id, label: localName(x, locale) }));
  const daysError = hasFieldError(state, "weekdays");

  return (
    <form action={formAction} className="grid gap-5">
      <div className="grid gap-4 sm:grid-cols-2">
        {select("levelId", s.level, named(options.levels))}
        {select("subjectId", s.subject, named(options.subjects))}
        {select("teacherId", s.teacher, named(options.teachers))}
        {select(
          "roomId",
          s.room,
          options.rooms.map((r) => ({ id: r.id, label: r.name })),
        )}
      </div>

      <fieldset className="flex flex-col gap-2" aria-describedby={daysError ? fieldErrorId("weekdays") : undefined}>
        <legend className="mb-1 text-sm font-medium">{s.days}</legend>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {WEEK_ORDER.map((d) => {
            const cid = `${uid}-day-${d}`;
            return (
              <div key={d} className="flex items-center gap-2">
                <Checkbox
                  id={cid}
                  checked={weekdays.includes(d)}
                  onCheckedChange={(v) => toggleDay(d, v === true)}
                  aria-invalid={daysError || undefined}
                />
                <Label htmlFor={cid} className="font-normal">
                  {formatWeekday(d, locale)}
                </Label>
              </div>
            );
          })}
        </div>
        {weekdays.map((d) => (
          <input key={d} type="hidden" name="weekdays" value={d} />
        ))}
        <FieldError result={state} name="weekdays" />
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-3">
        <Field id={`${uid}-startTime`} name="startTime" label={s.startTime} result={state}>
          {(aria) => (
            <Input
              id={`${uid}-startTime`}
              name="startTime"
              type="time"
              required
              dir="ltr"
              className="text-start"
              value={values.startTime}
              onChange={(e) => set("startTime")(e.target.value)}
              {...aria}
            />
          )}
        </Field>
        <Field id={`${uid}-endTime`} name="endTime" label={s.endTime} result={state}>
          {(aria) => (
            <Input
              id={`${uid}-endTime`}
              name="endTime"
              type="time"
              required
              dir="ltr"
              className="text-start"
              value={values.endTime}
              onChange={(e) => set("endTime")(e.target.value)}
              {...aria}
            />
          )}
        </Field>
        <Field id={`${uid}-monthlyFee`} name="monthlyFee" label={s.monthlyFee} hint={s.monthlyFeeHint} result={state}>
          {(aria) => (
            <Input
              id={`${uid}-monthlyFee`}
              name="monthlyFee"
              inputMode="decimal"
              required
              dir="ltr"
              className="text-start"
              maxLength={12}
              autoComplete="off"
              value={values.monthlyFee}
              onChange={(e) => set("monthlyFee")(e.target.value)}
              {...aria}
            />
          )}
        </Field>
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-3">
          <Switch
            id={`${uid}-web`}
            checked={showOnWebsite}
            onCheckedChange={setShowOnWebsite}
            aria-describedby={`${uid}-web-help`}
          />
          <Label htmlFor={`${uid}-web`}>{s.showOnWebsite}</Label>
        </div>
        <input type="hidden" name="showOnWebsite" value={showOnWebsite ? "true" : "false"} />
        <p id={`${uid}-web-help`} className="text-xs text-muted-foreground">
          {s.showOnWebsiteHelp}
        </p>
      </div>

      <div className="flex flex-wrap justify-end gap-2">
        <Button asChild variant="outline">
          <Link href={backHref}>{t.forms.cancel}</Link>
        </Button>
        <SubmitButton>{s.save}</SubmitButton>
      </div>
    </form>
  );
}
