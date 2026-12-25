/**
 * Whether the campaign builder may save, and if not, why. Pure, so the rules are tested apart
 * from the form.
 */

/** The international number reader: not needed yet, loading, loaded, or failed to load. */
export type NumbersState = "idle" | "loading" | "ready" | "failed";

export type SaveBlocker =
  | "uploading"
  | "loadingNumbers"
  | "typing"
  | "tooMany"
  | "typedTooLong"
  | "noRecipients"
  | "noName"
  | "noMessage"
  | "noPhone";

/**
 * Null when saving is allowed. While the reader loads, or the typed numbers haven't been read
 * since the last key, the list isn't final yet. A reader that failed to load doesn't block:
 * the list is read without it (Egyptian numbers work; foreign ones are skipped with a reason).
 */
export function saveBlocker(s: {
  numbers: NumbersState;
  /** The typed box changed since it was last read. */
  typing: boolean;
  recipients: number;
  tooMany: boolean;
  /** The typed box had more lines than are read: some numbers would be left out. */
  typedCut?: boolean;
  name: string;
  message: string;
  uploading: boolean;
  /** The phones picked one by one; null when it is sent from all of them. */
  phones?: readonly string[] | null;
}): SaveBlocker | null {
  if (s.uploading) return "uploading";
  if (s.numbers === "loading") return "loadingNumbers";
  if (s.typing) return "typing";
  if (s.tooMany) return "tooMany";
  if (s.typedCut) return "typedTooLong";
  if (s.recipients === 0) return "noRecipients";
  if (!s.name.trim()) return "noName";
  if (!s.message.trim()) return "noMessage";
  if (s.phones && s.phones.length === 0) return "noPhone";
  return null;
}
