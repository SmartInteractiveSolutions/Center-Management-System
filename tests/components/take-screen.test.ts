import { createElement, type ComponentProps, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { Register, RegisterRow } from "@/server/attendance/board";
import type { ScanResult } from "@/server/attendance/marks";

// Static rendering runs no effects and no clicks. The UI pieces that take clicks are replaced
// by stand-ins that render inline and keep each handler by its label, so a test can "click"
// it; a state update after rendering is a no-op on the server, while the action calls run.
const h = vi.hoisted(() => ({
  clicks: new Map<string, () => unknown>(),
  onCode: null as null | ((raw: string) => void),
  scanField: null as null | Record<string, unknown>,
}));

vi.mock("server-only", () => ({}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/lib/attendance/sounds", () => ({ playTone: vi.fn(), unlockOnGesture: vi.fn(() => () => undefined) }));
vi.mock("@/app/[lang]/(admin)/admin/attendance/actions", () => ({
  openSessionAction: vi.fn(),
  scanAction: vi.fn(),
  addGuestAction: vi.fn(),
  setMarkAction: vi.fn(),
  closeSessionAction: vi.fn(),
  reopenSessionAction: vi.fn(),
  registerAction: vi.fn(),
}));
vi.mock("@/components/scan/ScanField", async () => {
  const { createElement } = await import("react");
  return {
    ScanField: (props: { onCode: (raw: string) => void } & Record<string, unknown>) => {
      h.onCode = props.onCode;
      h.scanField = props;
      return createElement("input", { "data-scan-field": "", "aria-label": String(props.label) });
    },
  };
});
vi.mock("@/components/ui/button", async () => {
  const { createElement, isValidElement } = await import("react");
  const text = (n: unknown): string =>
    typeof n === "string" || typeof n === "number"
      ? String(n)
      : Array.isArray(n)
        ? n.map(text).join("")
        : isValidElement(n)
          ? text((n.props as { children?: unknown }).children)
          : "";
  return {
    Button: ({ children, onClick, ...rest }: { children?: unknown; onClick?: () => unknown } & Record<string, unknown>) => {
      const key = typeof rest["aria-label"] === "string" ? (rest["aria-label"] as string) : text(children);
      if (onClick) h.clicks.set(key, onClick);
      const attrs = { ...rest };
      for (const k of ["asChild", "variant", "size"]) delete attrs[k];
      return createElement("button", attrs, children as never);
    },
  };
});
vi.mock("@/components/forms/ConfirmDialog", async () => {
  const { createElement } = await import("react");
  return {
    ConfirmDialog: ({
      title,
      body,
      confirmLabel,
      onConfirm,
      children,
    }: {
      title: string;
      body: unknown;
      confirmLabel: string;
      onConfirm: () => void;
      children: unknown;
    }) => {
      h.clicks.set(`confirm:${confirmLabel}`, onConfirm);
      return createElement(
        "div",
        { "data-confirm": "" },
        children as never,
        createElement("h2", null, title),
        createElement("p", { "data-confirm-body": "" }, body as never),
      );
    },
  };
});

import * as actions from "@/app/[lang]/(admin)/admin/attendance/actions";
import { MUTED_KEY, POLL_MS, ScanBanner, TakeScreen, pollWhileVisible } from "@/components/attendance/TakeScreen";
import { sendsKeyToScan } from "@/components/scan/scan-keys";
import { playTone } from "@/lib/attendance/sounds";

const SESSION = "11111111-1111-4111-8111-111111111111";
const STUDENT = "22222222-2222-4222-8222-222222222222";
const TODAY = "2026-12-14";
const a = ar.client.attendance;

const row = (over: Partial<RegisterRow> = {}): RegisterRow => ({
  studentId: STUDENT,
  name: "سلمى أحمد",
  code: "M-000123",
  status: null,
  method: null,
  guest: false,
  markedAt: null,
  ...over,
});

function register(over: { closed?: boolean; closedAutomatically?: boolean; date?: string; rows?: RegisterRow[] } = {}): Register {
  const rows = over.rows ?? [
    row(),
    row({ studentId: "s-2", name: "عمر خالد", code: "M-000124" }),
    row({ studentId: "s-3", name: "منة علي", code: "M-000125" }),
    row({ studentId: "s-4", name: "يوسف حسن", code: "M-000126", status: "present", method: "scan", markedAt: "2026-12-14T14:02:00.000Z" }),
  ];
  const notYet = rows.filter((r) => r.status === null).length;
  return {
    session: {
      id: SESSION,
      groupId: "33333333-3333-4333-8333-333333333333",
      date: over.date ?? TODAY,
      closed: over.closed ?? false,
      closedAutomatically: over.closedAutomatically ?? false,
    },
    group: {
      level: { name: "تالتة ثانوي", nameEn: "Year 12" },
      subject: { name: "فيزياء", nameEn: "Physics" },
      teacher: { name: "أ. محمود", nameEn: "Mr Mahmoud" },
      startTime: "16:00",
      weekdays: [0, 2],
      endTime: "17:30",
      roomName: "قاعة 1",
    },
    rows,
    counts: {
      present: rows.filter((r) => !r.guest && r.status === "present").length,
      late: 0,
      absent: 0,
      excused: 0,
      notYet,
      roster: rows.filter((r) => !r.guest).length,
      guests: rows.filter((r) => r.guest).length,
    },
  };
}

const DICTS = { ar, en } as const;
const render = (el: ReactElement, locale: keyof typeof DICTS = "ar") =>
  renderToStaticMarkup(
    createElement(I18nProvider, { locale, t: DICTS[locale].client } as ComponentProps<typeof I18nProvider>, el),
  )
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&");

const screen = (props: Partial<ComponentProps<typeof TakeScreen>> = {}) =>
  render(
    createElement(TakeScreen, {
      register: register(),
      today: TODAY,
      rights: { add: true, edit: false },
      chooseBranch: false,
      canCollect: false,
      ...props,
    }),
  );

const banner = (outcome: ScanResult, onOutcome = vi.fn(), canCollect = false) =>
  render(createElement(ScanBanner, { sessionId: SESSION, banner: { outcome, at: "16:20" }, canCollect, onOutcome }));

const student = { id: STUDENT, name: "سلمى أحمد", code: "M-000123" };
const button = (html: string, label: string) => new RegExp(`<button[^>]*>${label}</button>`).test(html);
const flush = () => new Promise<void>((r) => setTimeout(r, 0));

beforeEach(() => {
  vi.clearAllMocks();
  h.clicks.clear();
  h.onCode = null;
  h.scanField = null;
});

describe("ScanBanner", () => {
  it("a marked (present) result is the green banner with the name", () => {
    const html = banner({ kind: "marked", status: "present", guest: false, student, owes: null });
    expect(html).toMatch(/data-tone="present"/);
    expect(html).toContain("<bdi>سلمى أحمد</bdi>");
    expect(html).toContain("حاضر");
  });

  it("a late result is the late (amber) banner with the time", () => {
    const html = banner({ kind: "marked", status: "late", guest: false, student, owes: null });
    expect(html).toMatch(/data-tone="late"/);
    expect(html).toContain("<bdi>سلمى أحمد</bdi>");
    expect(html).toContain("متأخر");
    expect(html).toContain("4:20 م");
  });

  it("already marked is the blue banner with the status and time", () => {
    const html = banner({ kind: "already", status: "late", markedAt: "2026-12-14T14:05:00.000Z", student, owes: null });
    expect(html).toMatch(/data-tone="already"/);
    expect(html).toContain(a.status.late);
    expect(html).toContain("4:05 م");
  });

  it("not in group shows «ضيفه كضيف», and clicking it calls addGuestAction then reports the outcome", async () => {
    const guestResult: ScanResult = { kind: "marked", status: "present", guest: true, student, owes: null };
    vi.mocked(actions.addGuestAction).mockResolvedValue({ ok: true, data: guestResult });
    const onOutcome = vi.fn();
    const html = banner({ kind: "notInGroup", student, owes: null }, onOutcome);
    expect(a.addGuest).toBe("ضيفه كضيف");
    expect(html).toMatch(/data-tone="notInGroup"/);
    expect(button(html, a.addGuest)).toBe(true);

    await h.clicks.get(a.addGuest)!();
    expect(actions.addGuestAction).toHaveBeenCalledWith(SESSION, STUDENT);
    await flush();
    expect(onOutcome).toHaveBeenCalledWith(guestResult);
  });

  it("a refused lost card is red, says why and shows the current card's code", () => {
    const html = banner({ kind: "refused", reason: "lost", studentName: "سلمى أحمد", currentCode: "M-000777" });
    expect(html).toMatch(/data-tone="refused"/);
    expect(html).toContain(a.refused.lost);
    expect(html).toContain("<bdi>M-000777</bdi>");
    expect(html).toContain("<bdi>سلمى أحمد</bdi>");
  });

  it("every refusal reason has its own words", () => {
    for (const reason of ["invalid", "otherBranch", "unknown", "blank", "term", "deleted", "inactive"] as const) {
      const html = banner({ kind: "refused", reason, studentName: null, currentCode: null });
      expect(html, reason).toContain(a.refused[reason]);
      expect(html, reason).toMatch(/data-tone="refused"/);
    }
  });

  it("a student who owes money: «عليه» on every answer that names them, beside the mark", () => {
    const results: ScanResult[] = [
      { kind: "marked", status: "present", guest: false, student, owes: 12_000 },
      { kind: "already", status: "late", markedAt: "2026-12-14T14:05:00.000Z", student, owes: 12_000 },
      { kind: "notInGroup", student, owes: 12_000 },
    ];
    for (const r of results) {
      const html = banner(r);
      expect(html.replace(/<[^>]+>/g, ""), r.kind).toContain("عليه 120 ج.م");
      expect(html, r.kind).not.toContain(a.collectNow);
    }
    // Still the green banner: the warning doesn't change the mark.
    expect(banner(results[0])).toMatch(/data-tone="present"/);
    expect(banner({ kind: "marked", status: "present", guest: false, student, owes: null })).not.toContain("عليه");
  });

  it("with payments.add, «حصّل دلوقتي» opens the collect screen for them, with the way back", () => {
    const html = banner({ kind: "marked", status: "present", guest: false, student, owes: 6000 }, vi.fn(), true);
    expect(a.collectNow).toBe("حصّل دلوقتي");
    expect(html).toContain(a.collectNow);
    expect(html).toContain(`href="/ar/admin/payments/collect?student=${STUDENT}&from=attendance&session=${SESSION}"`);
    expect(banner({ kind: "marked", status: "present", guest: false, student, owes: null }, vi.fn(), true)).not.toContain(
      a.collectNow,
    );
  });

  it("a closed session answers red", () => {
    const html = banner({ kind: "closed" });
    expect(html).toMatch(/data-tone="refused"/);
    expect(html).toContain(a.banner.closed);
  });
});

describe("pollWhileVisible", () => {
  // A document stand-in: an event target with a visibility state.
  const fakeDoc = (state: DocumentVisibilityState) =>
    Object.assign(new EventTarget(), { visibilityState: state }) as EventTarget & { visibilityState: DocumentVisibilityState };

  afterEach(() => {
    vi.useRealTimers();
  });

  it("refreshes at once when it starts (a page Activity shows again), then every POLL_MS", () => {
    vi.useFakeTimers();
    const refresh = vi.fn();
    const stop = pollWhileVisible(refresh, fakeDoc("visible"));
    expect(refresh).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(POLL_MS);
    expect(refresh).toHaveBeenCalledTimes(2);
    stop();
    vi.advanceTimersByTime(POLL_MS * 3);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("not while the tab is in the background; coming back refreshes at once", () => {
    vi.useFakeTimers();
    const refresh = vi.fn();
    const doc = fakeDoc("hidden");
    const stop = pollWhileVisible(refresh, doc);
    vi.advanceTimersByTime(POLL_MS * 2);
    expect(refresh).not.toHaveBeenCalled();
    doc.visibilityState = "visible";
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(refresh).toHaveBeenCalledTimes(1);
    stop();
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});

describe("sendsKeyToScan", () => {
  // A stand-in for the focused element: its tag, its attributes and its parent.
  type Fake = {
    tagName: string;
    isContentEditable: boolean;
    getAttribute: (n: string) => string | null;
    parentElement: Fake | null;
  };
  const el = (tag: string, attrs: Record<string, string> = {}, parent: Fake | null = null): Fake => ({
    tagName: tag.toUpperCase(),
    isContentEditable: attrs.contenteditable === "true",
    getAttribute: (n) => attrs[n] ?? null,
    parentElement: parent,
  });
  const key = (k: string, mods: Partial<Record<"ctrlKey" | "metaKey" | "altKey", boolean>> = {}) => ({
    key: k,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    ...mods,
  });
  const send = (k: ReturnType<typeof key>, focused: Fake | null, dialogOpen = false) =>
    sendsKeyToScan(k, focused as unknown as Element | null, dialogOpen);
  const btn = el("button", {}, el("div"));

  it("sends a card's characters from a button (after a click) or from nowhere", () => {
    expect(send(key("M"), btn)).toBe(true);
    expect(send(key("1"), btn)).toBe(true);
    expect(send(key("-"), null)).toBe(true);
  });

  it("never the Space key: it presses the focused button", () => {
    expect(send(key(" "), btn)).toBe(false);
  });

  it("leaves Enter and other named keys alone, as before", () => {
    expect(send(key("Enter"), btn)).toBe(false);
    expect(send(key("Tab"), btn)).toBe(false);
  });

  it("never with a modifier, in a field, or while a dialog is open", () => {
    expect(send(key("c", { ctrlKey: true }), btn)).toBe(false);
    expect(send(key("M"), el("input"))).toBe(false);
    expect(send(key("M"), el("textarea"))).toBe(false);
    expect(send(key("M"), el("select"))).toBe(false);
    expect(send(key("M"), el("div", { contenteditable: "true" }))).toBe(false);
    expect(send(key("M"), btn, true)).toBe(false);
  });

  it("never from a menu item or an option, or from inside an open menu or listbox", () => {
    for (const role of ["menuitem", "menuitemcheckbox", "menuitemradio", "option"]) {
      expect(send(key("M"), el("div", { role })), role).toBe(false);
    }
    const menu = el("div", { role: "menu" });
    expect(send(key("M"), el("span", {}, el("div", {}, menu)))).toBe(false);
    const listbox = el("ul", { role: "listbox" });
    expect(send(key("M"), el("li", {}, listbox))).toBe(false);
    // The trigger of an open menu (typeahead goes to the menu).
    expect(send(key("M"), el("button", { "aria-haspopup": "menu", "aria-expanded": "true" }))).toBe(false);
    expect(send(key("M"), el("button", { "aria-haspopup": "menu", "aria-expanded": "false" }))).toBe(true);
  });
});

describe("TakeScreen", () => {
  it("shows the header, the autofocused scan field and the three lists", () => {
    const html = screen();
    expect(html).toContain("<bdi>قاعة 1</bdi>");
    expect(html).toContain("data-scan-field");
    expect(h.scanField?.autoFocus).toBe(true);
    expect(a.notYet).toBe("لسه ماجاش");
    expect(html).toContain(a.notYet);
    expect(html).toContain(a.presentList);
    expect(html).toContain(a.guests);
    // present / roster
    expect(html).toContain("1/4");
  });

  it("each scan is one scanAction, in order, and plays the outcome's tone", async () => {
    const results: Array<(r: unknown) => void> = [];
    vi.mocked(actions.scanAction).mockImplementation(
      () => new Promise((resolve) => results.push(resolve as (r: unknown) => void)),
    );
    screen();
    h.onCode!("M-000123");
    h.onCode!("M-000124"); // ~100 ms later, while the first is out
    await flush();
    expect(actions.scanAction).toHaveBeenCalledTimes(1);
    expect(actions.scanAction).toHaveBeenLastCalledWith(SESSION, "M-000123");
    results[0]({ ok: true, data: { kind: "marked", status: "present", guest: false, student, owes: null } });
    await flush();
    expect(playTone).toHaveBeenCalledWith("ok");
    expect(actions.scanAction).toHaveBeenCalledTimes(2);
    expect(actions.scanAction).toHaveBeenLastCalledWith(SESSION, "M-000124");
    results[1]({ ok: true, data: { kind: "refused", reason: "unknown", studentName: null, currentCode: null } });
    await flush();
    expect(playTone).toHaveBeenLastCalledWith("error");
  });

  it("the row buttons are «حاضر» «متأخر» «بعذر» «غايب» and call setMarkAction", async () => {
    vi.mocked(actions.setMarkAction).mockResolvedValue({ ok: true, data: undefined });
    const html = screen({ register: register({ rows: [row()] }) });
    expect([a.status.present, a.status.late, a.status.excused, a.status.absent]).toEqual(["حاضر", "متأخر", "بعذر", "غايب"]);
    for (const s of [a.status.present, a.status.late, a.status.excused, a.status.absent]) {
      expect(button(html, s), s).toBe(true);
    }
    await h.clicks.get(a.status.excused)!();
    expect(actions.setMarkAction).toHaveBeenCalledWith(SESSION, STUDENT, "excused");
  });

  it("the close button asks first, saying how many will be marked absent, then closes", async () => {
    vi.mocked(actions.closeSessionAction).mockResolvedValue({ ok: true, data: { markedAbsent: 3 } });
    vi.mocked(actions.registerAction).mockResolvedValue({ ok: true, data: register({ closed: true }) });
    const html = screen();
    expect(a.close).toBe("اقفل الحصة");
    expect(html).toMatch(new RegExp(`<div data-confirm="">\\s*<button[^>]*>${a.close}</button>`));
    const body = /<p data-confirm-body="">(.*?)<\/p>/.exec(html)?.[1] ?? "";
    expect(body).toContain("3");
    expect(actions.closeSessionAction).not.toHaveBeenCalled();
    await h.clicks.get(`confirm:${a.close}`)!();
    expect(actions.closeSessionAction).toHaveBeenCalledWith(SESSION);
  });

  it("without attendance.add: no scan field, no row buttons, no close", () => {
    const html = screen({ rights: { add: false, edit: false } });
    expect(html).not.toContain("data-scan-field");
    expect(button(html, a.status.present)).toBe(false);
    expect(html).not.toContain(a.close);
  });

  it("a closed register is read-only; «افتح الحصة تاني» only with attendance.edit and only today", () => {
    expect(a.reopen).toBe("افتح الحصة تاني");
    const closed = register({ closed: true, rows: [row({ status: "absent", method: "close", markedAt: "2026-12-14T16:00:00.000Z" })] });
    const withEdit = screen({ register: closed, rights: { add: true, edit: true } });
    expect(withEdit).not.toContain("data-scan-field");
    expect(withEdit).not.toContain(a.close);
    expect(button(withEdit, a.reopen)).toBe(true);

    expect(button(screen({ register: closed, rights: { add: true, edit: false } }), a.reopen)).toBe(false);
    const yesterday = register({ closed: true, date: "2026-12-13", rows: closed.rows });
    expect(button(screen({ register: yesterday, rights: { add: true, edit: true } }), a.reopen)).toBe(false);
  });

  it("reopen calls reopenSessionAction", async () => {
    vi.mocked(actions.reopenSessionAction).mockResolvedValue({ ok: true, data: undefined });
    vi.mocked(actions.registerAction).mockResolvedValue({ ok: true, data: register() });
    screen({ register: register({ closed: true }), rights: { add: true, edit: true } });
    await h.clicks.get(a.reopen)!();
    expect(actions.reopenSessionAction).toHaveBeenCalledWith(SESSION);
  });

  it("a session the cron closed says «اتقفلت تلقائي»", () => {
    expect(a.closedAuto).toBe("اتقفلت تلقائي");
    expect(screen({ register: register({ closed: true, closedAutomatically: true }) })).toContain(a.closedAuto);
    expect(screen({ register: register({ closed: true }) })).not.toContain(a.closedAuto);
  });

  it("after close, attendance.edit keeps the row buttons; attendance.add alone does not", () => {
    const closed = register({ closed: true, rows: [row({ status: "absent", method: "close", markedAt: "2026-12-14T16:00:00.000Z" })] });
    expect(button(screen({ register: closed, rights: { add: true, edit: true } }), a.status.present)).toBe(true);
    expect(button(screen({ register: closed, rights: { add: true, edit: false } }), a.status.present)).toBe(false);
  });

  it("has a mute toggle, remembered under saqr.attendance.muted", () => {
    expect(MUTED_KEY).toBe("saqr.attendance.muted");
    const html = screen();
    expect(html).toContain(`aria-label="${a.mute}"`);
  });

  it("renders in English too", () => {
    const html = render(
      createElement(TakeScreen, {
        register: register(),
        today: TODAY,
        rights: { add: true, edit: false },
        chooseBranch: false,
        canCollect: false,
      }),
      "en",
    );
    expect(html).toContain(en.client.attendance.notYet);
    expect(html).toContain("Physics");
  });
});
