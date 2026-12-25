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

export { selectClass } from "./select-class";
