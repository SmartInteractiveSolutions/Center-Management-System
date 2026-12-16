/** Roles whose own keys (typeahead, Space to pick) belong to them, and the containers of such items. */
const KEEPS_KEYS = new Set(["menuitem", "menuitemcheckbox", "menuitemradio", "option", "menu", "menubar", "listbox"]);
const FIELD_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);

type FocusedLike = Pick<Element, "tagName" | "getAttribute"> & {
  isContentEditable?: boolean;
  parentElement: FocusedLike | null;
};

/**
 * Whether a keydown on a scanning screen should move focus to the scan field (so a desk scan
 * typed while a button has focus lands in the field). Only single characters other than Space,
 * with no Ctrl, Cmd or Alt: Space presses the focused button, and Enter and other named keys
 * keep their meaning. Never while a dialog is open, in a field, on a menu item or option, inside
 * an open menu or listbox, or on the trigger of an open menu (its typeahead).
 */
export function sendsKeyToScan(
  e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey">,
  focused: Element | null,
  dialogOpen: boolean,
): boolean {
  if (e.key.length !== 1 || e.key === " " || e.ctrlKey || e.metaKey || e.altKey) return false;
  if (dialogOpen) return false;
  const el = focused as FocusedLike | null;
  if (!el) return true;
  if (FIELD_TAGS.has(el.tagName.toUpperCase()) || el.isContentEditable) return false;
  if (el.getAttribute("aria-expanded") === "true" && (el.getAttribute("aria-haspopup") ?? "false") !== "false") {
    return false;
  }
  for (let node: FocusedLike | null = el; node; node = node.parentElement) {
    const role = node.getAttribute("role");
    if (role && KEEPS_KEYS.has(role)) return false;
  }
  return true;
}

/** Keys further apart than this are not one scan (a desk scanner sends them in milliseconds). */
const SCAN_GAP_MS = 1000;

type PanelKey = Pick<
  KeyboardEvent,
  "key" | "repeat" | "ctrlKey" | "metaKey" | "altKey" | "preventDefault"
>;

/**
 * Reads key presses made while a button, not a scan field, has the focus. Characters followed
 * at once by Enter are a scan: `onScan` gets them and the Enter doesn't press the button. Enter
 * alone is the button's; a held Enter is ignored, so it never presses twice. `at` is in ms.
 */
export function createPanelKeys(onScan: (raw: string) => void) {
  let typed = "";
  let last = 0;
  return (e: PanelKey, at: number): void => {
    if (e.key === "Enter") {
      if (e.repeat) return e.preventDefault();
      const raw = at - last <= SCAN_GAP_MS ? typed : "";
      typed = "";
      if (raw === "") return;
      e.preventDefault();
      onScan(raw);
      return;
    }
    if (e.key.length !== 1 || e.key === " " || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    typed = at - last <= SCAN_GAP_MS ? typed + e.key : e.key;
    last = at;
  };
}
