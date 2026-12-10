"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useId, useRef, useState, useTransition, type ReactNode } from "react";
import { CheckIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { toast } from "sonner";
import { lookupCardAction } from "@/app/[lang]/(admin)/admin/cards/actions";
import { registerStudentAction } from "@/app/[lang]/(admin)/admin/students/actions";
import { FieldError } from "@/components/forms/FieldError";
import { FormField, hasFieldError, selectClass } from "@/components/forms/FormField";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { useResultToast } from "@/components/forms/useResultToast";
import { ScanField } from "@/components/scan/ScanField";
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
import { Textarea } from "@/components/ui/textarea";
import { localizePath } from "@/i18n/config";
import { fill } from "@/i18n/fill";
import { formatError } from "@/i18n/format-error";
import { useI18n } from "@/i18n/I18nProvider";
import { interpolate } from "@/i18n/interpolate";
import { localName } from "@/i18n/local-name";
import type { ActionResult } from "@/lib/action-result";
import { groupDisplayName } from "@/lib/group-name";
import { createLatest, settledAction } from "@/lib/latest-request";
import type { CardLookup } from "@/server/students/cards";
import type { GroupOption, LevelOption } from "@/server/students/student-reads";
import { ParentPhoneLookup, useParentLookup } from "./ParentPhoneLookup";

// The «طالب جديد» popup (spec §6 "Registering", §8.1): scan a blank card, and the form unlocks
// with the ID locked in; then name, level, the parent by phone, groups and the folded extras.
// «سجّل الطالب» saves it all in one transaction and opens the profile.

export type BlankCard = Extract<CardLookup, { kind: "blank" }>;

const profilePath = (id: string) => `/admin/students/${id}`;

/** A required field's label: the text and a star. */
function required(label: string): ReactNode {
  return (
    <>
      {label} <span aria-hidden className="text-destructive">*</span>
    </>
  );
}

/** What a scanned or typed card is, in words: the next step on a blank card, a stop on anything else. */
export function LookupMessage({ lookup }: { lookup: CardLookup }) {
  const { t, locale } = useI18n();
  const s = t.students;
  const ok = lookup.kind === "blank";
  const profile = (id: string) => (
    <Link href={localizePath(locale, profilePath(id))} className="font-medium underline underline-offset-4">
      {s.openProfile}
    </Link>
  );

  let body: ReactNode;
  switch (lookup.kind) {
    case "blank":
      body = <p>{s.lookupBlank}</p>;
      break;
    case "active":
      body = (
        <>
          <p className="font-bold">{fill(s.lookupActive, { name: <bdi>{lookup.studentName}</bdi> })}</p>
          {lookup.deleted && <p>{s.deletedStudent}</p>}
          <p>{profile(lookup.studentId)}</p>
        </>
      );
      break;
    case "retired":
      body = (
        <>
          <p className="font-bold">{s.lookupRetired}</p>
          {lookup.studentName && <p>{fill(s.retiredOwner, { name: <bdi>{lookup.studentName}</bdi> })}</p>}
          {lookup.currentCode && <p>{fill(s.retiredNow, { code: <bdi>{lookup.currentCode}</bdi> })}</p>}
          <p>{lookup.reason === "lost" ? s.retiredLost : s.retiredTerm}</p>
          {lookup.studentId && <p>{profile(lookup.studentId)}</p>}
        </>
      );
      break;
    case "otherBranch":
      body = <p className="font-bold">{s.lookupOtherBranch}</p>;
      break;
    case "unknown":
      body = <p className="font-bold">{s.lookupUnknown}</p>;
      break;
    case "invalid":
      body = <p className="font-bold">{s.lookupInvalid}</p>;
      break;
  }

  return (
    <div
      role="status"
      className={
        ok
          ? "flex gap-2 rounded-lg border border-primary/50 bg-primary/10 px-3 py-2 text-sm"
          : "flex gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm"
      }
    >
      {ok ? (
        <CheckIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" />
      ) : (
        <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
      )}
      <div className="flex min-w-0 flex-col gap-0.5">{body}</div>
    </div>
  );
}

/** The groups picked for the new student: chips with ✕, and «+ ضيف مجموعة» for the rest. */
function GroupPicker({
  id,
  groups,
  levelId,
  value,
  onChange,
  result,
}: {
  id: string;
  groups: GroupOption[];
  levelId: string;
  value: string[];
  onChange: (ids: string[]) => void;
  result: ActionResult<unknown> | null;
}) {
  const { t, locale } = useI18n();
  const s = t.students;
  const byId = new Map(groups.map((g) => [g.id, g]));
  // The chosen level's groups first.
  const available = groups
    .filter((g) => g.active && !value.includes(g.id))
    .sort((a, b) => Number(a.levelId !== levelId) - Number(b.levelId !== levelId));

  return (
    <div className="flex flex-col gap-1.5">
      <span id={`${id}-label`} className="text-sm font-medium">
        {s.groupsLabel}
      </span>
      {value.length > 0 && (
        <ul aria-labelledby={`${id}-label`} className="flex flex-wrap gap-1.5">
          {value.map((gid) => {
            const g = byId.get(gid);
            if (!g) return null;
            const name = groupDisplayName(g.group, locale);
            return (
              <li key={gid} className="inline-flex items-center gap-1 rounded-full bg-muted py-0.5 ps-3 pe-1 text-xs">
                <bdi>{name}</bdi>
                <input type="hidden" name="groupId" value={gid} />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={interpolate(s.removeGroup, { group: name })}
                  onClick={() => onChange(value.filter((x) => x !== gid))}
                >
                  <XIcon aria-hidden />
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      {available.length > 0 ? (
        <select
          aria-labelledby={`${id}-label`}
          className={selectClass}
          value=""
          onChange={(e) => {
            if (e.target.value) onChange([...value, e.target.value]);
          }}
        >
          <option value="">{s.addGroup}</option>
          {available.map((g) => (
            <option key={g.id} value={g.id}>
              {groupDisplayName(g.group, locale)}
            </option>
          ))}
        </select>
      ) : (
        value.length === 0 && <p className="text-sm text-muted-foreground">{s.noGroupsAvailable}</p>
      )}
      <FieldError result={result} name="groups" />
    </div>
  );
}

const EXTRA_FIELDS = ["gender", "phone", "school", "address", "notes"] as const;

/** Steps 1 and 2. Mounted afresh on each opening, so it always starts empty (or with the card handed in). */
function NewStudentForm({
  levels,
  groups,
  checked,
  onDone,
}: {
  levels: LevelOption[];
  groups: GroupOption[];
  checked?: BlankCard;
  onDone: () => void;
}) {
  const { t, locale } = useI18n();
  const s = t.students;
  const uid = useId();
  const router = useRouter();

  // Step 1: the card.
  const [lookup, setLookup] = useState<CardLookup | null>(checked ?? null);
  const [looking, startLookup] = useTransition();
  // Two scans in a row: only the newer answer counts, however the replies arrive.
  const [latest] = useState(createLatest);
  const scan = (raw: string) =>
    startLookup(async () => {
      const { current, value: res } = await latest(() => settledAction(() => lookupCardAction(raw)));
      if (!current) return;
      if (res.ok) setLookup(res.data);
      else toast.error(formatError(t.errors, locale, res.error));
    });
  const blank = lookup?.kind === "blank" ? lookup : null;

  // Step 2: the form, controlled so a refused save keeps what was typed.
  const [state, formAction] = useActionState<ActionResult<{ id: string; code: string }> | null, FormData>(
    registerStudentAction,
    null,
  );
  useResultToast(state, s.registered);
  // Once per saved result, however often the popup re-renders while it closes.
  const handled = useRef<object | null>(null);
  useEffect(() => {
    if (!state?.ok || handled.current === state) return;
    handled.current = state;
    onDone();
    router.push(localizePath(locale, profilePath(state.data.id)));
  }, [state, onDone, router, locale]);

  const [values, setValues] = useState({ fullName: "", levelId: "", gender: "", phone: "", school: "", address: "", notes: "" });
  const set = (k: keyof typeof values) => (v: string) => setValues((p) => ({ ...p, [k]: v }));
  const [parentPhone, setParentPhone] = useState("");
  const [parentName, setParentName] = useState("");
  const [linkedId, setLinkedId] = useState<string | null>(null);
  const parentLookup = useParentLookup(parentPhone);
  const [groupIds, setGroupIds] = useState<string[]>([]);
  // A family already has this phone: it must be linked, never doubled.
  const needsLink = parentLookup.kind === "found" && linkedId !== parentLookup.parent.id;
  const extrasRefused = EXTRA_FIELDS.some((f) => hasFieldError(state, f));

  return (
    <div className="grid gap-4">
      {blank ? (
        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-medium">{s.cardLabel}</span>
          <div className="flex items-center gap-2">
            <p className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg border border-primary px-2.5 font-bold text-brand-800 dark:text-brand-300">
              <CheckIcon aria-hidden className="size-4 shrink-0" />
              <bdi>{blank.code}</bdi>
            </p>
            <Button type="button" variant="outline" onClick={() => setLookup(null)}>
              {s.changeCard}
            </Button>
          </div>
        </div>
      ) : (
        <ScanField onCode={scan} label={s.cardLabel} hint={s.cardHint} autoFocus pending={looking} dir="ltr" />
      )}
      {lookup && <LookupMessage lookup={lookup} />}

      <form action={formAction} className="grid gap-4">
        {blank && <input type="hidden" name="code" value={blank.code} />}
        <FieldError result={state} name="code" />
        {!blank && <p className="text-sm text-muted-foreground">{s.formLocked}</p>}
        <fieldset key={blank?.code ?? "locked"} disabled={!blank} className="grid gap-4 disabled:opacity-60">
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id={`${uid}-name`} name="fullName" label={required(s.fullName)} result={state}>
              {(aria) => (
                <Input
                  id={`${uid}-name`}
                  name="fullName"
                  required
                  maxLength={80}
                  autoComplete="off"
                  autoFocus={!!blank}
                  value={values.fullName}
                  onChange={(e) => set("fullName")(e.target.value)}
                  {...aria}
                />
              )}
            </FormField>
            <FormField id={`${uid}-level`} name="levelId" label={required(s.level)} result={state}>
              {(aria) => (
                <select
                  id={`${uid}-level`}
                  name="levelId"
                  required
                  className={selectClass}
                  value={values.levelId}
                  onChange={(e) => set("levelId")(e.target.value)}
                  {...aria}
                >
                  <option value="">{s.pickLevel}</option>
                  {levels.map((l) => (
                    <option key={l.id} value={l.id}>
                      {localName(l, locale)}
                    </option>
                  ))}
                </select>
              )}
            </FormField>
          </div>

          <ParentPhoneLookup
            id={uid}
            phone={parentPhone}
            onPhoneChange={(v) => {
              setParentPhone(v);
              setLinkedId(null);
            }}
            lookup={parentLookup}
            linkedId={linkedId}
            onLink={setLinkedId}
            parentName={parentName}
            onParentNameChange={setParentName}
            result={state}
          />

          <GroupPicker
            id={`${uid}-groups`}
            groups={groups}
            levelId={values.levelId}
            value={groupIds}
            onChange={setGroupIds}
            result={state}
          />

          <details open={extrasRefused || undefined} className="group rounded-lg bg-muted/40 px-3 py-2">
            <summary className="cursor-pointer text-sm font-medium">
              {s.extras} <span className="font-normal text-muted-foreground">({s.extrasHint})</span>
            </summary>
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              <FormField id={`${uid}-gender`} name="gender" label={s.gender} result={state}>
                {(aria) => (
                  <select
                    id={`${uid}-gender`}
                    name="gender"
                    className={selectClass}
                    value={values.gender}
                    onChange={(e) => set("gender")(e.target.value)}
                    {...aria}
                  >
                    <option value="">{s.genderUnset}</option>
                    <option value="male">{s.male}</option>
                    <option value="female">{s.female}</option>
                  </select>
                )}
              </FormField>
              <FormField id={`${uid}-phone`} name="phone" label={`${s.studentPhone} (${s.optional})`} result={state}>
                {(aria) => (
                  <Input
                    id={`${uid}-phone`}
                    name="phone"
                    type="tel"
                    inputMode="tel"
                    dir="ltr"
                    className="text-start"
                    maxLength={20}
                    autoComplete="off"
                    value={values.phone}
                    onChange={(e) => set("phone")(e.target.value)}
                    {...aria}
                  />
                )}
              </FormField>
              <FormField id={`${uid}-school`} name="school" label={`${s.school} (${s.optional})`} result={state}>
                {(aria) => (
                  <Input
                    id={`${uid}-school`}
                    name="school"
                    maxLength={80}
                    autoComplete="off"
                    value={values.school}
                    onChange={(e) => set("school")(e.target.value)}
                    {...aria}
                  />
                )}
              </FormField>
              <FormField id={`${uid}-address`} name="address" label={`${s.address} (${s.optional})`} result={state}>
                {(aria) => (
                  <Input
                    id={`${uid}-address`}
                    name="address"
                    maxLength={160}
                    autoComplete="off"
                    value={values.address}
                    onChange={(e) => set("address")(e.target.value)}
                    {...aria}
                  />
                )}
              </FormField>
              <div className="sm:col-span-2">
                <FormField id={`${uid}-notes`} name="notes" label={`${s.notes} (${s.optional})`} result={state}>
                  {(aria) => (
                    <Textarea
                      id={`${uid}-notes`}
                      name="notes"
                      maxLength={500}
                      rows={3}
                      value={values.notes}
                      onChange={(e) => set("notes")(e.target.value)}
                      {...aria}
                    />
                  )}
                </FormField>
              </div>
            </div>
          </details>
        </fieldset>

        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              {t.forms.cancel}
            </Button>
          </DialogClose>
          <SubmitButton disabled={!blank || needsLink}>{s.register}</SubmitButton>
        </DialogFooter>
      </form>
    </div>
  );
}

/**
 * The «طالب جديد» popup. `canWrite` is false in "All branches": the popup then asks for a
 * branch and offers no scan field (a registration always belongs to one branch). `checked` is
 * a blank card already looked up (a scan on the Students page), so the form opens unlocked.
 * Mount it with a new `key` for each opening, so it starts empty.
 */
export function NewStudentDialog({
  levels,
  groups,
  canWrite,
  open,
  onOpenChange,
  checked,
}: {
  levels: LevelOption[];
  /** The branch's groups; only active ones are offered. */
  groups: GroupOption[];
  canWrite: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  checked?: BlankCard;
}) {
  const { t } = useI18n();
  const s = t.students;
  const close = () => onOpenChange(false);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{s.addTitle}</DialogTitle>
          {canWrite && <DialogDescription>{s.addDescription}</DialogDescription>}
        </DialogHeader>
        {canWrite ? (
          <NewStudentForm levels={levels} groups={groups} checked={checked} onDone={close} />
        ) : (
          <>
            <DialogDescription className="rounded-xl bg-muted p-4">{t.errors.chooseBranch}</DialogDescription>
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline">
                  {t.forms.close}
                </Button>
              </DialogClose>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
