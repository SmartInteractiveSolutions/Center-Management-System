"use client";

import { PlusIcon, XIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useLayoutEffect, useReducer, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import {
  createRequirementAction,
  updateRequirementAction,
} from "@/app/[lang]/(admin)/admin/payments/requirements/actions";
import { searchStudentsAction } from "@/app/[lang]/(admin)/admin/search-actions";
import { FormField, selectClass } from "@/components/forms/FormField";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { fill } from "@/i18n/fill";
import { formatNumber } from "@/i18n/format";
import { formatError } from "@/i18n/format-error";
import { useI18n } from "@/i18n/I18nProvider";
import { interpolate } from "@/i18n/interpolate";
import { localName } from "@/i18n/local-name";
import type { ActionResult } from "@/lib/action-result";
import type { ErrorPayload } from "@/lib/errors";
import { groupDisplayName } from "@/lib/group-name";
import { createTurns, settledAction } from "@/lib/latest-request";
import { parseMoneyToPiasters } from "@/lib/money";
import type { RequirementDetail, RequirementInput, RequirementOpened } from "@/server/payments/requirements";
import type { GroupOption, LevelOption } from "@/server/students/student-reads";
import { amountInput, dueDateText } from "./labels";

// «بند جديد» and «عدّل» of the one-off charges (spec 2026-12-14-payments-design §5.8). Saving
// may charge hundreds of students, so a save whose answer never came closes the form and says to
// check the list, never to try again.

const TITLE_MAX = 80;

type Picked = { id: string; name: string; code: string };
type Kind = RequirementInput["target"]["kind"];

/** What is typed and picked; the amount in pounds. */
export type RequirementValues = {
  title: string;
  amount: string;
  optional: boolean;
  kind: Kind;
  groupId: string;
  levelId: string;
  students: Picked[];
  /** `YYYY-MM-DD` */
  dueDate: string;
};

type FieldErrors = Partial<Record<"title" | "amount" | "target" | "dueDate", ErrorPayload>>;

/**
 * The form as the server's input, or null with what is wrong by field. An edit may add no
 * student: those already in stay. The server checks the same again.
 */
export function readRequirementForm(
  v: RequirementValues,
  editing: boolean,
): { input: RequirementInput | null; errors: FieldErrors } {
  const errors: FieldErrors = {};
  const title = v.title.trim();
  if (!title) errors.title = { code: "required" };
  const amount = parseMoneyToPiasters(v.amount);
  if (amount === null || amount <= 0) errors.amount = { code: "invalidAmount" };
  if (!v.dueDate) errors.dueDate = { code: "invalidDate" };
  const missing = { group: !v.groupId, level: !v.levelId, students: v.students.length === 0 && !editing }[v.kind];
  if (missing) errors.target = { code: "required" };
  if (amount === null || Object.keys(errors).length > 0) return { input: null, errors };
  const target: RequirementInput["target"] =
    v.kind === "group"
      ? { kind: "group", groupId: v.groupId }
      : v.kind === "level"
        ? { kind: "level", levelId: v.levelId }
        : { kind: "students", studentIds: v.students.map((s) => s.id) };
  return { input: { title, amount, optional: v.optional, target, dueDate: v.dueDate }, errors };
}

type Editing = RequirementDetail["requirement"];

function initialValues(editing: Editing | null, today: string): RequirementValues {
  return {
    title: editing?.title ?? "",
    amount: editing ? amountInput(editing.amount) : "",
    optional: editing?.optional ?? false,
    kind: editing?.target ?? "group",
    groupId: editing?.groupId ?? "",
    levelId: editing?.levelId ?? "",
    students: [],
    dueDate: editing?.dueDate ?? today,
  };
}

/** Students searched by name or ID and added one by one; `inIds` are already in. */
function StudentPicker({
  picked,
  inIds,
  editing,
  onChange,
}: {
  picked: Picked[];
  inIds: ReadonlySet<string>;
  editing: boolean;
  onChange: (students: Picked[]) => void;
}) {
  const { t, locale } = useI18n();
  const f = t.payments.requirements.form;
  const uid = useId();
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Awaited<ReturnType<typeof searchStudentsAction>> | null>(null);
  const [searching, setSearching] = useState(0);
  const [turns] = useState(createTurns);

  const search = async () => {
    if (!q.trim()) return;
    const current = turns.take();
    setSearching((n) => n + 1);
    const res = await settledAction(() => searchStudentsAction(q));
    setSearching((n) => n - 1);
    if (current()) setFound(res);
  };
  const chosen = new Set(picked.map((s) => s.id));

  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={`${uid}-q`}>{editing ? f.addStudents : f.students}</Label>
      <div className="flex gap-2">
        <Input
          id={`${uid}-q`}
          type="search"
          dir="auto"
          maxLength={80}
          autoComplete="off"
          placeholder={f.search}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            // Enter searches; it never saves the form.
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            e.preventDefault();
            if (!e.repeat) void search();
          }}
        />
        <Button type="button" variant="outline" disabled={searching > 0} onClick={() => void search()}>
          {f.searchButton}
        </Button>
      </div>
      {found && !found.ok && (
        <p role="alert" className="text-sm text-destructive">
          {formatError(t.errors, locale, found.error)}
        </p>
      )}
      {found?.ok && found.data.results.length === 0 && (
        <p role="status" className="text-sm text-muted-foreground">
          {f.noResults}
        </p>
      )}
      {found?.ok && found.data.results.length > 0 && (
        <ul className="flex flex-col gap-1">
          {found.data.results.map((r) => {
            const already = chosen.has(r.id) || inIds.has(r.id);
            return (
              <li key={r.id} className="flex flex-wrap items-center gap-2 rounded-lg bg-muted/50 px-3 py-1.5 text-sm">
                <bdi className="font-medium">{r.fullName}</bdi>
                <bdi className="me-auto text-muted-foreground">{r.code}</bdi>
                {already ? (
                  <span className="text-muted-foreground">{f.alreadyIn}</span>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    aria-label={interpolate(f.addStudent, { name: r.fullName })}
                    onClick={() => onChange([...picked, { id: r.id, name: r.fullName, code: r.code }])}
                  >
                    <PlusIcon aria-hidden />
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {picked.length > 0 && (
        <>
          <p className="text-sm font-medium">{interpolate(f.chosen, { count: formatNumber(picked.length, locale) })}</p>
          <ul className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">
            {picked.map((s) => (
              <li key={s.id} className="flex items-center gap-1 rounded-full bg-muted ps-3 text-sm">
                <bdi>{s.name}</bdi>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label={interpolate(f.removeStudent, { name: s.name })}
                  onClick={() => onChange(picked.filter((p) => p.id !== s.id))}
                >
                  <XIcon aria-hidden />
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

type FormProps = {
  /** The requirement being edited; null for a new one. */
  editing: Editing | null;
  options: { levels: LevelOption[]; groups: GroupOption[] };
  /** Cairo's today, the default due date. */
  today: string;
  /** With `students.view`: students can be searched for. */
  canSearch: boolean;
  /** Students already in the one being edited. */
  inIds?: ReadonlySet<string>;
};

const NOBODY: ReadonlySet<string> = new Set();

/** The form itself. `refusal` is the server's last answer, when it refused. */
export function RequirementForm({
  editing,
  options,
  today,
  canSearch,
  inIds = NOBODY,
  saving,
  refusal,
  initial,
  onCancel,
  onSubmit,
}: FormProps & {
  saving: boolean;
  refusal: Extract<ActionResult<unknown>, { ok: false }> | null;
  /** For tests. */
  initial?: RequirementValues;
  onCancel: () => void;
  /** `opened`: what an edit's form showed when it was opened; null for a new one. */
  onSubmit: (input: RequirementInput, opened: RequirementOpened | null) => void;
}) {
  const { t, locale } = useI18n();
  const f = t.payments.requirements.form;
  const uid = useId();
  const [v, setV] = useState(() => initial ?? initialValues(editing, today));
  // Kept from the opening: the page may read the requirement again under the open form.
  const [opened] = useState<RequirementOpened | null>(() => {
    if (!editing) return null;
    const { title, amount, groupId, levelId, dueDate } = editing;
    return { title, amount, groupId, levelId, dueDate };
  });
  const set = (over: Partial<RequirementValues>) => setV((old) => ({ ...old, ...over }));
  // What is missing is said once saving was tried; before that the form is just unfinished.
  const [tried, setTried] = useState(false);
  const { input, errors } = readRequirementForm(v, editing !== null);
  const result: ActionResult<unknown> | null =
    tried && !input ? { ok: false, error: { code: "invalid" }, fieldErrors: errors as Record<string, ErrorPayload> } : refusal;
  const groups = options.groups.filter((g) => g.active || g.id === editing?.groupId);
  const groupName = (g: GroupOption) => {
    const name = groupDisplayName(g.group, locale);
    return g.active ? name : interpolate(f.stopped, { name });
  };

  /** Whom the due date charges besides those charged on saving. */
  const dueHint = () => {
    if (v.optional) return undefined;
    if (v.kind === "students") return f.dueHintStudents;
    // Another group or level is charged whole on saving; the same one isn't (§5.8).
    const same = opened && (v.kind === "group" ? v.groupId === opened.groupId : v.levelId === opened.levelId);
    if (same && opened.dueDate < today && v.dueDate > opened.dueDate) {
      return interpolate(f.dueHintMoved, { date: dueDateText(opened.dueDate, locale) });
    }
    return f.dueHint;
  };

  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        if (input) onSubmit(input, opened);
      }}
    >
      <FormField id={`${uid}-title`} name="title" label={f.title} hint={f.titleHint} result={result}>
        {(aria) => (
          <Input
            id={`${uid}-title`}
            dir="auto"
            maxLength={TITLE_MAX}
            autoComplete="off"
            value={v.title}
            readOnly={saving}
            onChange={(e) => set({ title: e.target.value })}
            {...aria}
          />
        )}
      </FormField>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField id={`${uid}-amount`} name="amount" label={f.amount} hint={t.payments.collect.amountHint} result={result}>
          {(aria) => (
            <Input
              id={`${uid}-amount`}
              dir="ltr"
              inputMode="decimal"
              maxLength={20}
              autoComplete="off"
              className="text-start"
              value={v.amount}
              readOnly={saving}
              onChange={(e) => set({ amount: e.target.value })}
              {...aria}
            />
          )}
        </FormField>
        <FormField id={`${uid}-due`} name="dueDate" label={f.due} hint={dueHint()} result={result}>
          {(aria) => (
            <Input
              id={`${uid}-due`}
              type="date"
              dir="ltr"
              className="text-start"
              value={v.dueDate}
              readOnly={saving}
              onChange={(e) => set({ dueDate: e.target.value })}
              {...aria}
            />
          )}
        </FormField>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${uid}-type`}>{f.type}</Label>
          <select
            id={`${uid}-type`}
            className={selectClass}
            value={v.optional ? "optional" : "required"}
            disabled={saving || editing !== null}
            onChange={(e) => set({ optional: e.target.value === "optional" })}
          >
            <option value="required">{t.payments.requirements.required}</option>
            <option value="optional">{t.payments.requirements.optional}</option>
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${uid}-for`}>{f.for}</Label>
          <select
            id={`${uid}-for`}
            className={selectClass}
            value={v.kind}
            disabled={saving || editing !== null}
            onChange={(e) => set({ kind: e.target.value as Kind })}
          >
            <option value="group">{f.forGroup}</option>
            <option value="level">{f.forLevel}</option>
            <option value="students">{f.forStudents}</option>
          </select>
        </div>
      </div>
      {v.kind !== "students" && (
        <FormField id={`${uid}-target`} name="target" label={v.kind === "group" ? f.group : f.level} result={result}>
          {(aria) => (
            <select
              id={`${uid}-target`}
              className={selectClass}
              value={v.kind === "group" ? v.groupId : v.levelId}
              disabled={saving}
              onChange={(e) => set(v.kind === "group" ? { groupId: e.target.value } : { levelId: e.target.value })}
              {...aria}
            >
              <option value="">{v.kind === "group" ? f.pickGroup : f.pickLevel}</option>
              {v.kind === "group"
                ? groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {groupName(g)}
                    </option>
                  ))
                : options.levels.map((l) => (
                    <option key={l.id} value={l.id}>
                      {localName(l, locale)}
                    </option>
                  ))}
            </select>
          )}
        </FormField>
      )}
      {v.kind === "students" &&
        (canSearch ? (
          <div className="flex flex-col gap-1.5">
            <StudentPicker
              picked={v.students}
              inIds={inIds}
              editing={editing !== null}
              onChange={(students) => !saving && set({ students })}
            />
            {result && !result.ok && result.fieldErrors?.target && (
              <p role="alert" className="text-sm text-destructive">
                {formatError(t.errors, locale, result.fieldErrors.target)}
              </p>
            )}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{f.noSearch}</p>
        ))}
      {result && !result.ok && !result.fieldErrors && (
        <p role="alert" className="text-sm font-medium text-destructive">
          {formatError(t.errors, locale, result.error)}
        </p>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" disabled={saving} onClick={onCancel}>
          {t.forms.cancel}
        </Button>
        <Button type="submit" disabled={saving} aria-busy={saving}>
          {editing ? f.save : f.create}
        </Button>
      </DialogFooter>
    </form>
  );
}

export type RequirementDialogState = {
  open: boolean;
  /** The server's refusal of what is in the open form. */
  refusal: Extract<ActionResult<unknown>, { ok: false }> | null;
  /** The title of a save whose answer never came. */
  unsure: string | null;
};

export type RequirementDialogAction =
  | { type: "open" }
  | { type: "close" }
  | { type: "refused"; refusal: Extract<ActionResult<unknown>, { ok: false }> }
  | { type: "unsure"; title: string };

export const closedDialog: RequirementDialogState = { open: false, refusal: null, unsure: null };

export function requirementDialogReducer(
  s: RequirementDialogState,
  a: RequirementDialogAction,
): RequirementDialogState {
  switch (a.type) {
    case "open":
      return { ...closedDialog, open: true };
    case "close":
      return closedDialog;
    case "refused":
      return { ...s, refusal: a.refusal };
    case "unsure":
      return { ...closedDialog, unsure: a.title };
  }
}

/**
 * The button and its dialog: «بند جديد», or «عدّل» with `editing`. `onSettled` runs after the
 * server answered or may have saved (not for a refused field), for the page to read itself again.
 */
export function RequirementDialog({
  disabled = false,
  onSettled,
  initialState = closedDialog,
  editing = null,
  ...form
}: Omit<FormProps, "editing"> & {
  editing?: Editing | null;
  /** The figures it would open with may be old. */
  disabled?: boolean;
  onSettled?: () => void;
  /** For tests. */
  initialState?: RequirementDialogState;
}) {
  const { t, locale } = useI18n();
  const f = t.payments.requirements.form;
  const router = useRouter();
  const [s, dispatch] = useReducer(requirementDialogReducer, initialState);
  const [saving, setSaving] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  // Set at once, unlike `saving`: a double click never creates it twice.
  const busy = useRef(false);
  // Next keeps this page mounted (hidden by <Activity>) after it is left: leaving closes the form,
  // and an answer still to come is told by a toast instead.
  const [visits] = useState(createTurns);
  useLayoutEffect(
    () => () => {
      visits.end();
      dispatch({ type: "close" });
    },
    [visits],
  );

  const submit = async (input: RequirementInput, opened: RequirementOpened | null) => {
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    const sameVisit = visits.take();
    const title = <bdi>{input.title}</bdi>;
    try {
      const res = await settledAction<{ charged: number } | void>(() =>
        editing ? updateRequirementAction(editing.id, input, opened!) : createRequirementAction(input),
      );
      const shown = sameVisit();
      if (res.ok) {
        const text = editing ? f.saved : input.optional ? f.createdOptional : f.created;
        toast.success(fill(text, { title, count: formatNumber(res.data?.charged ?? 0, locale) }));
        if (shown) dispatch({ type: "close" });
      } else if (res.error.code === "unknown") {
        // It may be saved: the form must not stay open to be sent again.
        if (shown) {
          dispatch({ type: "unsure", title: input.title });
          if (!onSettled) startRefresh(() => router.refresh());
        } else {
          toast.error(fill(f.unsure, { title }), {
            duration: Infinity,
            action: { label: t.payments.collect.dismiss, onClick: () => {} },
          });
        }
      } else if (shown) {
        dispatch({ type: "refused", refusal: res });
        if (res.fieldErrors) return;
      } else {
        const problem = formatError(t.errors, locale, Object.values(res.fieldErrors ?? {})[0] ?? res.error);
        toast.error(fill(f.leftProblem, { title, problem }), { duration: 20_000 });
      }
      if (shown) onSettled?.();
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };

  return (
    <>
      <Button
        type="button"
        className="w-fit"
        variant={editing ? "outline" : "default"}
        disabled={disabled || saving || refreshing}
        onClick={() => dispatch({ type: "open" })}
      >
        {!editing && <PlusIcon aria-hidden />}
        {editing ? f.edit : f.add}
      </Button>
      {s.unsure !== null && (
        <p
          role="alert"
          className="w-full rounded-lg border border-destructive/40 bg-destructive/10 p-3 font-medium text-destructive"
        >
          {fill(f.unsure, { title: <bdi>{s.unsure}</bdi> })}
        </p>
      )}
      <Dialog open={s.open} onOpenChange={(open) => !open && !saving && dispatch({ type: "close" })}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editing ? fill(f.editTitle, { title: <bdi>{editing.title}</bdi> }) : f.addTitle}</DialogTitle>
            <DialogDescription>{editing ? f.editBody : f.addBody}</DialogDescription>
          </DialogHeader>
          {/* Mounts with each opening, so it never starts with an old draft. */}
          {s.open && (
            <RequirementForm
              {...form}
              editing={editing}
              saving={saving}
              refusal={s.refusal}
              onCancel={() => dispatch({ type: "close" })}
              onSubmit={(input, opened) => void submit(input, opened)}
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
