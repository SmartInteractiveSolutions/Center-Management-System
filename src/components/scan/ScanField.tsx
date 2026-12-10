"use client";

import { useId, useRef, useState } from "react";
import { CameraIcon, Loader2Icon, SearchIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useI18n } from "@/i18n/I18nProvider";
import { CameraScanner } from "./CameraScanner";

/** What `submitOnEnter` needs from a key press on the scan input. */
type ScanKeyEvent = {
  key: string;
  currentTarget: { value: string };
  preventDefault: () => void;
  nativeEvent?: { isComposing?: boolean };
};

/**
 * Enter submits, whatever typed it: a desk scanner types the code and presses Enter, and a
 * person does the same. The raw text goes to `onCode` (normalising is the server's job) and
 * the field clears, ready for the next card. Enter never submits a surrounding form.
 */
export function submitOnEnter(e: ScanKeyEvent, onCode: (raw: string) => void): void {
  if (e.key !== "Enter" || e.nativeEvent?.isComposing) return;
  e.preventDefault();
  const raw = e.currentTarget.value;
  e.currentTarget.value = "";
  if (raw.trim()) onCode(raw);
}

/**
 * A scan field (spec §5): a text input for a desk scanner or typing, a look-up button, and a
 * camera button that reads the card's QR or barcode in the page. Uncontrolled, so a scanner's
 * burst of keys never re-renders the page. The input has no `name`: it is never submitted.
 */
export function ScanField({
  onCode,
  label,
  autoFocus = false,
  hint,
  pending = false,
  placeholder,
  dir = "auto",
}: {
  onCode: (raw: string) => void;
  label: string;
  autoFocus?: boolean;
  hint?: string;
  /** A look-up is running: the button shows it; the input stays open for the next scan. */
  pending?: boolean;
  placeholder?: string;
  dir?: "auto" | "ltr";
}) {
  const { t } = useI18n();
  const s = t.scan;
  const uid = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [cameraOpen, setCameraOpen] = useState(false);

  const submitTyped = () => {
    const input = inputRef.current;
    if (!input) return;
    const raw = input.value;
    input.value = "";
    if (raw.trim()) onCode(raw);
    input.focus();
  };

  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={`${uid}-scan`}>{label}</Label>
      <div className="flex gap-2">
        <Input
          ref={inputRef}
          id={`${uid}-scan`}
          autoFocus={autoFocus}
          dir={dir}
          className="text-start"
          maxLength={80}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          enterKeyHint="search"
          placeholder={placeholder}
          aria-describedby={hint ? `${uid}-hint` : undefined}
          onKeyDown={(e) => submitOnEnter(e, onCode)}
        />
        <Button type="button" variant="outline" size="icon" aria-label={s.submit} aria-busy={pending} onClick={submitTyped}>
          {pending ? <Loader2Icon aria-hidden className="animate-spin" /> : <SearchIcon aria-hidden />}
        </Button>
        <Button type="button" variant="outline" size="icon" aria-label={s.camera} onClick={() => setCameraOpen(true)}>
          <CameraIcon aria-hidden />
        </Button>
      </div>
      {hint && (
        <p id={`${uid}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
      <Dialog open={cameraOpen} onOpenChange={setCameraOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{s.cameraTitle}</DialogTitle>
            <DialogDescription>{s.cameraHint}</DialogDescription>
          </DialogHeader>
          {cameraOpen && <CameraScanner onCode={onCode} onClose={() => setCameraOpen(false)} />}
        </DialogContent>
      </Dialog>
    </div>
  );
}
