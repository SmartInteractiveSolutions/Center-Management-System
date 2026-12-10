"use client";

import { Fragment, useEffect, useState, type ReactNode } from "react";
import { CheckIcon, Loader2Icon, LinkIcon } from "lucide-react";
import { findParentByPhoneAction } from "@/app/[lang]/(admin)/admin/students/actions";
import { FormField } from "@/components/forms/FormField";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Locale } from "@/i18n/config";
import { fill } from "@/i18n/fill";
import { formatNumber } from "@/i18n/format";
import type { ClientDictionary } from "@/i18n/get-dictionary";
import { useI18n } from "@/i18n/I18nProvider";
import { interpolate } from "@/i18n/interpolate";
import type { ActionResult } from "@/lib/action-result";
import { toWesternDigits } from "@/lib/digits";
import type { FoundParent } from "@/server/students/parents";

// The parent half of the «طالب جديد» popup (spec §6 "Registering", step 3): as the phone is
// typed, the branch's family with that phone shows with «اربط»; with none, a name field for a
// new parent appears. One family per phone, so typing it differently still finds it (the
// server normalises `+20…`, Arabic digits and dashes).

/** A phone this long (in digits, any script) is worth looking up. */
export const PARENT_LOOKUP_MIN_DIGITS = 8;
/** Typing pauses this long before a look-up. */
export const PARENT_LOOKUP_DELAY_MS = 300;

export type ParentLookup =
  | { kind: "idle" }
  | { kind: "looking" }
  | { kind: "found"; parent: FoundParent }
  | { kind: "none" };

/** Whether `phone` has enough digits (Western or Arabic-Indic) to look up. */
export function shouldLookUpParent(phone: string): boolean {
  return (toWesternDigits(phone).match(/\d/g)?.length ?? 0) >= PARENT_LOOKUP_MIN_DIGITS;
}

/**
 * The family holding `phone`, looked up 300 ms after typing stops, once it has 8 digits. A
 * newer phone always wins over an older answer. A failed look-up reads as "none", so the
 * new-parent field shows and the server has the last word on save.
 */
export function useParentLookup(phone: string): ParentLookup {
  const [answer, setAnswer] = useState<{ phone: string; lookup: ParentLookup } | null>(null);
  const ready = shouldLookUpParent(phone);
  useEffect(() => {
    if (!ready) return;
    let live = true;
    const timer = setTimeout(async () => {
      let lookup: ParentLookup = { kind: "none" };
      try {
        const res = await findParentByPhoneAction(phone);
        if (res.ok && res.data) lookup = { kind: "found", parent: res.data };
      } catch {
        // Offline or the like: treat as no match.
      }
      if (live) setAnswer({ phone, lookup });
    }, PARENT_LOOKUP_DELAY_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [phone, ready]);
  if (!ready) return { kind: "idle" };
  return answer?.phone === phone ? answer.lookup : { kind: "looking" };
}

/**
 * «أحمد علي — عنده 2 أبناء هنا (مريم، عمر)»: the family's name, how many children it has
 * here, and their names, each in `<bdi>`. None, one and two have their own wording.
 */
function foundLine(s: ClientDictionary["students"], parent: FoundParent, locale: Locale): ReactNode {
  const n = parent.children.length;
  const template =
    n === 0 ? s.foundParentNone : n === 1 ? s.foundParentOne : n === 2 ? s.foundParentTwo : s.foundParentMany;
  return fill(template, {
    name: <bdi>{parent.name}</bdi>,
    count: formatNumber(n, locale),
    names: parent.children.map((c, i) => (
      <Fragment key={c.id}>
        {i > 0 && s.listSeparator}
        <bdi>{c.fullName}</bdi>
      </Fragment>
    )),
  });
}

/** The family id a refused save names (`parentPhoneTaken` on `parentPhone`), to offer «اربط». */
function takenParentId(result: ActionResult<unknown> | null): string | null {
  if (!result || result.ok) return null;
  const err = result.fieldErrors?.parentPhone;
  const id = err?.code === "parentPhoneTaken" ? err.params?.parentId : undefined;
  return typeof id === "string" ? id : null;
}

/**
 * The parent phone, what its look-up found, and the hidden fields `registerInputFromForm`
 * reads: `parentMode` (`link` with `parentId`, or `new` with `parentName` and `parentPhone`).
 */
export function ParentPhoneLookup({
  id,
  phone,
  onPhoneChange,
  lookup,
  linkedId,
  onLink,
  parentName,
  onParentNameChange,
  result,
}: {
  id: string;
  phone: string;
  onPhoneChange: (phone: string) => void;
  lookup: ParentLookup;
  linkedId: string | null;
  onLink: (parentId: string | null) => void;
  parentName: string;
  onParentNameChange: (name: string) => void;
  result: ActionResult<unknown> | null;
}) {
  const { t, locale } = useI18n();
  const s = t.students;
  const taken = takenParentId(result);
  const nameRefused = !!result && !result.ok && !!result.fieldErrors?.parentName;
  const showName = !linkedId && (lookup.kind === "none" || nameRefused);

  return (
    <div className="flex flex-col gap-2">
      <FormField
        id={`${id}-phone`}
        name="parentPhone"
        label={
          <>
            {s.parentPhone} <span aria-hidden className="text-destructive">*</span>
          </>
        }
        hint={s.parentPhoneHint}
        result={result}
      >
        {(aria) => (
          <Input
            id={`${id}-phone`}
            name="parentPhone"
            type="tel"
            inputMode="tel"
            dir="ltr"
            className="text-start"
            required
            maxLength={20}
            autoComplete="off"
            value={phone}
            onChange={(e) => onPhoneChange(e.target.value)}
            {...aria}
          />
        )}
      </FormField>

      <input type="hidden" name="parentMode" value={linkedId ? "link" : "new"} />
      {linkedId && <input type="hidden" name="parentId" value={linkedId} />}

      <div aria-live="polite" className="empty:hidden">
        {lookup.kind === "looking" && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2Icon aria-hidden className="size-4 animate-spin" />
            {s.lookingParent}
          </p>
        )}
        {lookup.kind === "found" && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-primary/50 bg-primary/10 px-3 py-2 text-sm">
            <div className="me-auto min-w-0">
              <p className="font-bold">{foundLine(s, lookup.parent, locale)}</p>
              {linkedId === lookup.parent.id && (
                <p className="flex items-center gap-1 text-foreground">
                  <CheckIcon aria-hidden className="size-4 text-primary" />
                  {s.linked}
                </p>
              )}
            </div>
            {linkedId === lookup.parent.id ? (
              <Button type="button" variant="outline" size="sm" onClick={() => onLink(null)}>
                {s.unlink}
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                onClick={() => onLink(lookup.parent.id)}
                aria-label={interpolate(s.linkLabel, { name: lookup.parent.name })}
              >
                <LinkIcon aria-hidden />
                {s.link}
              </Button>
            )}
          </div>
        )}
      </div>

      {taken && taken !== linkedId && (
        <Button type="button" variant="outline" size="sm" className="w-fit" onClick={() => onLink(taken)}>
          <LinkIcon aria-hidden />
          {s.linkTaken}
        </Button>
      )}
      {linkedId && linkedId === taken && lookup.kind !== "found" && (
        <p className="flex items-center gap-1 text-sm">
          <CheckIcon aria-hidden className="size-4 text-primary" />
          {s.linked}
        </p>
      )}

      {showName && (
        <FormField
          id={`${id}-parent-name`}
          name="parentName"
          label={
            <>
              {s.parentName} <span aria-hidden className="text-destructive">*</span>
            </>
          }
          hint={s.newParentNote}
          result={result}
        >
          {(aria) => (
            <Input
              id={`${id}-parent-name`}
              name="parentName"
              required
              maxLength={80}
              autoComplete="off"
              value={parentName}
              onChange={(e) => onParentNameChange(e.target.value)}
              {...aria}
            />
          )}
        </FormField>
      )}
    </div>
  );
}
