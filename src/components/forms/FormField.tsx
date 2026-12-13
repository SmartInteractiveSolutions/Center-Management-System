"use client";

import type { ComponentProps, ReactNode } from "react";
import { FieldError, fieldErrorId } from "@/components/forms/FieldError";
import { Label } from "@/components/ui/label";
import type { ActionResult } from "@/lib/action-result";

export function hasFieldError(result: ActionResult<unknown> | null, name: string): boolean {
  return !!result && !result.ok && !!result.fieldErrors?.[name];
}

/** Label, control, optional hint and the field's error, wired with aria-invalid / aria-describedby. */
export function FormField({
  id,
  name,
  label,
  hint,
  result,
  children,
}: {
  id: string;
  name: string;
  label: ReactNode;
  /** Text, or nodes when it holds user data in `<bdi>` (see `fill`). */
  hint?: ReactNode;
  result: ActionResult<unknown> | null;
  children: (aria: Pick<ComponentProps<"input">, "aria-invalid" | "aria-describedby">) => ReactNode;
}) {
  const err = hasFieldError(result, name);
  const describedBy = [err ? fieldErrorId(name) : null, hint ? `${id}-hint` : null]
    .filter(Boolean)
    .join(" ");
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

export const selectClass =
  "h-8 w-full min-w-0 rounded-lg border border-input bg-transparent px-2.5 text-base outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:bg-input/30 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40";
