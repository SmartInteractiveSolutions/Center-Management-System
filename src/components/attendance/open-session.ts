import { startTransition } from "react";
import { openSessionAction } from "@/app/[lang]/(admin)/admin/attendance/actions";
import type { ErrorPayload } from "@/lib/errors";

// Opening today's session from a button («ابدأ الحصة» on the attendance home, «خد الغياب» on
// the group page). With Cache Components, Next keeps a visited page mounted under <Activity>
// with its React state (node_modules/next/dist/docs/app/guides/preserving-ui-state.md), so the
// busy state must be cleared on success too, or the buttons are still disabled on coming back.

export type OpenDeps = {
  /** The group being opened, or null when done. */
  setOpening: (groupId: string | null) => void;
  /** Goes to the session's take screen (a `router.push`). */
  go: (sessionId: string) => void;
  /** Shows a failure (a toast). */
  fail: (error: ErrorPayload) => void;
};

/**
 * Opens (or continues) today's session of `groupId` and goes to its take screen. On success the
 * navigation and the busy reset share one transition, so the button stays busy until the take
 * screen shows and is free when Activity shows this page again. On failure: reset, then `fail`.
 */
export async function openSessionAndGo(groupId: string, { setOpening, go, fail }: OpenDeps): Promise<void> {
  setOpening(groupId);
  let res: Awaited<ReturnType<typeof openSessionAction>>;
  try {
    res = await openSessionAction(groupId);
  } catch {
    setOpening(null);
    fail({ code: "unknown" });
    return;
  }
  if (!res.ok) {
    setOpening(null);
    fail(res.error);
    return;
  }
  const { sessionId } = res.data;
  startTransition(() => {
    go(sessionId);
    setOpening(null);
  });
}
