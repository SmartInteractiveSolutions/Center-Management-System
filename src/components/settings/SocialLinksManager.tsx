"use client";

import { ArrowDown, ArrowUp } from "lucide-react";
import { useActionState, useCallback, useEffect, useId, useState, useTransition } from "react";
import {
  createSocialLinkAction,
  deleteSocialLinkAction,
  moveSocialLinkAction,
  updateSocialLinkAction,
} from "@/app/[lang]/(admin)/admin/settings/actions";
import { ConfirmDialog } from "@/components/forms/ConfirmDialog";
import { FieldError, fieldErrorId } from "@/components/forms/FieldError";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { useResultToast } from "@/components/forms/useResultToast";
import { SocialIcon } from "@/components/site/SocialIcon";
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
import type { ActionResult } from "@/lib/action-result";
import { hasAllPermissions } from "@/lib/permissions";
import type { Role } from "@/lib/roles";
import type { SocialLink, SocialLinkKind } from "@/server/site/social-links";

const KINDS: readonly SocialLinkKind[] = ["whatsapp", "tiktok", "facebook", "instagram", "youtube", "website"];

type Values = { label: string; kind: SocialLinkKind; url: string };

/** Add (no `link`) or edit a link. `onDone` runs after a successful save. */
function LinkForm({ link, onDone }: { link: SocialLink | null; onDone: () => void }) {
  const { t } = useI18n();
  const s = t.settings.socialLinks;
  const uid = useId();
  const action = link ? updateSocialLinkAction.bind(null, link.id) : createSocialLinkAction;
  const [state, formAction] = useActionState<ActionResult<unknown> | null, FormData>(action, null);
  useResultToast(state);
  useEffect(() => {
    if (state?.ok) onDone();
  }, [state, onDone]);

  // Controlled, so a failed save keeps what was typed.
  const [values, setValues] = useState<Values>({
    label: link?.label ?? "",
    kind: link?.kind ?? "whatsapp",
    url: link?.url ?? "",
  });
  const set = (name: keyof Values) => (v: string) => setValues((prev) => ({ ...prev, [name]: v }));
  const invalid = (name: keyof Values) => !!state && !state.ok && !!state.fieldErrors?.[name];
  const describe = (name: keyof Values, hint: boolean) =>
    [invalid(name) ? fieldErrorId(name) : null, hint ? `${uid}-${name}-hint` : null].filter(Boolean).join(" ") ||
    undefined;

  return (
    <form action={formAction} className="grid gap-4">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${uid}-label`}>{s.label}</Label>
        <Input
          id={`${uid}-label`}
          name="label"
          value={values.label}
          onChange={(e) => set("label")(e.target.value)}
          required
          maxLength={60}
          aria-invalid={invalid("label") || undefined}
          aria-describedby={describe("label", true)}
          autoComplete="off"
        />
        <p id={`${uid}-label-hint`} className="text-xs text-muted-foreground">
          {s.labelHint}
        </p>
        <FieldError result={state} name="label" />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${uid}-kind`}>{s.kind}</Label>
        <select
          id={`${uid}-kind`}
          name="kind"
          value={values.kind}
          onChange={(e) => set("kind")(e.target.value)}
          aria-invalid={invalid("kind") || undefined}
          aria-describedby={describe("kind", false)}
          className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm dark:bg-input/30"
        >
          {KINDS.map((k) => (
            <option key={k} value={k}>
              {s.kinds[k]}
            </option>
          ))}
        </select>
        <FieldError result={state} name="kind" />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${uid}-url`}>{s.url}</Label>
        <Input
          id={`${uid}-url`}
          name="url"
          dir="ltr"
          type="url"
          inputMode="url"
          value={values.url}
          onChange={(e) => set("url")(e.target.value)}
          required
          maxLength={500}
          aria-invalid={invalid("url") || undefined}
          aria-describedby={describe("url", true)}
          autoComplete="off"
          placeholder="https://"
        />
        <p id={`${uid}-url-hint`} className="text-xs text-muted-foreground">
          {s.urlHint}
        </p>
        <FieldError result={state} name="url" />
      </div>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            {t.forms.cancel}
          </Button>
        </DialogClose>
        <SubmitButton>{t.settings.save}</SubmitButton>
      </DialogFooter>
    </form>
  );
}

/**
 * The Settings section for the centre's social links, in the order the public links page shows them.
 * Add and edit in a dialog, delete with a confirm, and ↑/↓ to reorder. The page renders it
 * only for the roles that may write; the actions check the same rule.
 */
export function SocialLinksManager({ links }: { links: SocialLink[] }) {
  const { t } = useI18n();
  const s = t.settings.socialLinks;
  // `null`: closed; `"new"`: the add dialog; a link: its edit dialog.
  const [dialog, setDialog] = useState<SocialLink | "new" | null>(null);
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pending, start] = useTransition();
  useResultToast(result);
  const close = useCallback(() => setDialog(null), []);

  const run = (fn: () => Promise<ActionResult>) => start(async () => setResult(await fn()));
  const editing = dialog !== null && dialog !== "new" ? dialog : null;

  return (
    <section aria-labelledby="social-links-heading" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="social-links-heading" className="text-xl font-black">
            {s.title}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">{s.description}</p>
        </div>
        <Button onClick={() => setDialog("new")}>{s.add}</Button>
      </div>

      {links.length === 0 ? (
        <p className="text-sm text-muted-foreground">{s.empty}</p>
      ) : (
        <ul className="grid gap-3">
          {links.map((link, i) => {
            const [before, after = ""] = s.deleteBody.split("{name}");
            return (
              <li
                key={link.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <SocialIcon kind={link.kind} className="size-6 shrink-0" />
                  <div className="min-w-0">
                    <p className="font-bold">
                      <bdi>{link.label}</bdi>
                    </p>
                    <p className="truncate text-sm text-muted-foreground">
                      <bdi dir="ltr">{link.url}</bdi>
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    size="icon"
                    disabled={pending || i === 0}
                    aria-label={`${s.moveUp}: ${link.label}`}
                    onClick={() => run(() => moveSocialLinkAction(link.id, "up"))}
                  >
                    <ArrowUp aria-hidden />
                  </Button>
                  <Button
                    variant="outline"
                    size="icon"
                    disabled={pending || i === links.length - 1}
                    aria-label={`${s.moveDown}: ${link.label}`}
                    onClick={() => run(() => moveSocialLinkAction(link.id, "down"))}
                  >
                    <ArrowDown aria-hidden />
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={`${t.settings.edit}: ${link.label}`}
                    onClick={() => setDialog(link)}
                  >
                    {t.settings.edit}
                  </Button>
                  <ConfirmDialog
                    title={s.deleteTitle}
                    body={
                      <>
                        {before}
                        <bdi>{link.label}</bdi>
                        {after}
                      </>
                    }
                    confirmLabel={t.settings.delete}
                    destructive
                    onConfirm={() => run(() => deleteSocialLinkAction(link.id))}
                  >
                    <Button
                      variant="destructive"
                      size="sm"
                      disabled={pending}
                      aria-label={`${t.settings.delete}: ${link.label}`}
                    >
                      {t.settings.delete}
                    </Button>
                  </ConfirmDialog>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <Dialog open={dialog !== null} onOpenChange={(open) => !open && close()}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{editing ? s.editTitle : s.addTitle}</DialogTitle>
            <DialogDescription>{editing ? s.editDescription : s.description}</DialogDescription>
          </DialogHeader>
          {dialog !== null && <LinkForm key={editing?.id ?? "new"} link={editing} onDone={close} />}
        </DialogContent>
      </Dialog>
    </section>
  );
}

/** The Settings section: shown to the owner, managers and the developer; staff never see it, whatever they were granted. */
export function SocialLinksSection({ role, links }: { role: Role; links: SocialLink[] }) {
  return hasAllPermissions(role) ? <SocialLinksManager links={links} /> : null;
}
