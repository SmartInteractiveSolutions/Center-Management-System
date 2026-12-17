import { createElement, type ComponentProps, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { CollectContext } from "@/server/payments/collect";
import type { ChargeRow } from "@/server/payments/ledger";

// Static rendering runs no effects and no clicks. Buttons are replaced by stand-ins that keep
// each handler by its label, so a test can "click" one; a state update after rendering is a
// no-op on the server, while the action calls run. The state the clicks lead to is checked
// through the screen's reducer, and rendered through `initialState`.
const h = vi.hoisted(() => ({
  clicks: new Map<string, () => unknown>(),
  onCode: null as null | ((raw: string) => void),
  /** What the screen dispatched, in order: folded over the reducer it is the state it leads to. */
  dispatched: [] as unknown[],
  /** The screen's layout and plain effects, which static rendering never runs. */
  layout: [] as (() => unknown)[],
  effects: [] as (() => unknown)[],
}));

vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useLayoutEffect: (fn: () => unknown) => void h.layout.push(fn),
    useEffect: (fn: () => unknown) => void h.effects.push(fn),
    useEffectEvent: (fn: unknown) => fn,
    useReducer: (reducer: never, initial: never) => {
      const [s, dispatch] = react.useReducer(reducer, initial) as unknown as [unknown, (a: unknown) => void];
      return [
        s,
        (a: unknown) => {
          h.dispatched.push(a);
          dispatch(a);
        },
      ];
    },
  };
});

vi.mock("server-only", () => ({}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/app/[lang]/(admin)/admin/payments/actions", () => ({
  findStudentForCollectAction: vi.fn(),
  collectContextAction: vi.fn(),
  collectPaymentAction: vi.fn(),
}));
vi.mock("@/app/[lang]/(admin)/admin/payments/requirements/actions", () => ({ optInAction: vi.fn() }));
vi.mock("@/app/[lang]/(admin)/admin/search-actions", () => ({ searchStudentsAction: vi.fn() }));
vi.mock("@/components/scan/ScanField", async () => {
  const { createElement } = await import("react");
  return {
    ScanField: (props: { onCode: (raw: string) => void; label: string; autoFocus?: boolean }) => {
      h.onCode = props.onCode;
      return createElement("input", {
        "data-scan-field": "",
        "aria-label": props.label,
        autoFocus: props.autoFocus,
      });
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

import { toast } from "sonner";
import * as actions from "@/app/[lang]/(admin)/admin/payments/actions";
import { optInAction } from "@/app/[lang]/(admin)/admin/payments/requirements/actions";
import { searchStudentsAction } from "@/app/[lang]/(admin)/admin/search-actions";
import {
  CollectScreen,
  collectReducer,
  initialCollectState,
  planPayment,
  saveOutcome,
  type CollectAction,
  type CollectState,
} from "@/components/payments/CollectScreen";
import { receiptHref } from "@/components/payments/labels";
import { createPanelKeys } from "@/components/scan/scan-keys";
import { createTurns } from "@/lib/latest-request";

const STUDENT = "22222222-2222-4222-8222-222222222222";
const PAYMENT = "44444444-4444-4444-8444-444444444444";
const GROUP = "تالتة ثانوي – رياضيات – 4:00 م – السبت – أ. أحمد سمير";
const c = ar.client.payments.collect;

const row = (over: Partial<ChargeRow> & { id: string; period: string }): ChargeRow => {
  const { period, ...rest } = over;
  return {
    kind: "monthly",
    label: { period, groupName: GROUP, title: null },
    amount: 6000,
    paid: 0,
    remaining: 6000,
    dueDate: `${period}-01`,
    status: "open",
    due: true,
    createdAt: "2026-12-01T00:00:00.000Z",
    waiveReason: null,
    ...rest,
  };
};

const DEC = row({ id: "c-dec", period: "2026-12" });
const NOV = row({ id: "c-nov", period: "2026-11", paid: 2000, remaining: 4000, status: "partial" });
const JAN = row({ id: "c-jan", period: "2027-01", due: false });

function context(
  over: { charges?: ChargeRow[]; owes?: number; credit?: number; monthlyFees?: number; offers?: CollectContext["offers"] } = {},
): CollectContext {
  const charges = over.charges ?? [DEC];
  const dueNow = charges.filter((x) => x.due).reduce((s, x) => s + x.remaining, 0);
  return {
    student: { id: STUDENT, name: "سلمى أحمد", code: "M-000123", active: true, groups: [GROUP] },
    ledger: { charges, credit: over.credit ?? 0, dueNow, owes: over.owes ?? dueNow },
    monthlyFees: over.monthlyFees ?? 6000,
    thisMonthRemaining: charges.filter((x) => x.label.period === "2026-12").reduce((s, x) => s + x.remaining, 0),
    offers: over.offers ?? [],
  };
}

const state = (over: Partial<CollectState> = {}): CollectState => ({
  ...initialCollectState(context()),
  ...over,
});

const DICTS = { ar, en } as const;
const render = (el: ReactElement, locale: keyof typeof DICTS = "ar") =>
  renderToStaticMarkup(
    createElement(I18nProvider, { locale, t: DICTS[locale].client } as ComponentProps<typeof I18nProvider>, el),
  )
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&");

const screen = (s: CollectState, props: Partial<ComponentProps<typeof CollectScreen>> = {}) =>
  render(createElement(CollectScreen, { initial: s.ctx, canSearch: true, canPrint: true, initialState: s, ...props }));

/** The text of the confirm line, tags stripped. */
const confirmText = (html: string) => {
  const m = /<p[^>]*data-confirm=""[^>]*>([\s\S]*?)<\/p>/.exec(html);
  return m ? m[1].replace(/<[^>]+>/g, "") : null;
};

/** The state `from` ends in after everything the screen dispatched. */
const after = (from: CollectState) => (h.dispatched as CollectAction[]).reduce(collectReducer, from);

/** The page shown: runs the effects of the last render. Returns "leave the page". */
const show = () => {
  const cleanups = [...h.layout, ...h.effects].map((fn) => fn());
  return () => cleanups.forEach((fn) => typeof fn === "function" && fn());
};

const flush = () => new Promise<void>((r) => setTimeout(r, 0));
const open = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  h.clicks.clear();
  h.onCode = null;
  h.dispatched.length = 0;
  h.layout.length = 0;
  h.effects.length = 0;
  vi.stubGlobal("window", { open });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the chips", () => {
  it("«المستحق» fills what the student owes", () => {
    const ctx = context({ charges: [NOV, DEC], owes: 10_000 });
    const s = collectReducer(initialCollectState(ctx), { type: "chip", chip: "owes" });
    expect(s.amountText).toBe("100");
    const odd = collectReducer(initialCollectState(context({ owes: 12_050 })), { type: "chip", chip: "owes" });
    expect(odd.amountText).toBe("120.50");
  });

  it("«الشهر ده» fills this month's remaining fees", () => {
    const ctx = context({ charges: [NOV, DEC] });
    expect(collectReducer(initialCollectState(ctx), { type: "chip", chip: "thisMonth" }).amountText).toBe("60");
  });

  it("«+ شهر قدام» and «+ شهرين قدام» add the monthly fees to the amount", () => {
    const ctx = context({ monthlyFees: 6000 });
    const s0 = initialCollectState(ctx);
    expect(collectReducer(s0, { type: "chip", chip: "plus1" }).amountText).toBe("60");
    const s1 = collectReducer({ ...s0, amountText: "60" }, { type: "chip", chip: "plus1" });
    expect(s1.amountText).toBe("120");
    expect(collectReducer({ ...s0, amountText: "٦٠" }, { type: "chip", chip: "plus2" }).amountText).toBe("180");
    // An amount that doesn't read counts as nothing.
    expect(collectReducer({ ...s0, amountText: "abc" }, { type: "chip", chip: "plus1" }).amountText).toBe("60");
  });

  it("are rendered with their labels", () => {
    const html = screen(state());
    for (const label of [c.chips.owes, c.chips.thisMonth, c.chips.plus1, c.chips.plus2]) {
      expect(html).toContain(`>${label}</button>`);
    }
  });
});

describe("the confirm line", () => {
  it("default mode names the fees paid and the credit left", () => {
    const html = screen(state({ amountText: "100" }));
    const line = confirmText(html)!;
    expect(line).toContain("ديسمبر 2026");
    expect(line).toContain(GROUP);
    expect(line).toContain("60 ج.م");
    expect(line).toContain("40 ج.م");
    expect(line).toContain("رصيد");
  });

  it("default mode pays every open fee oldest first, due or not, a part when the money runs out", () => {
    const ctx = context({ charges: [NOV, DEC, JAN] });
    const plan = planPayment(ctx, 12_000, null);
    expect(plan.lines.map((l) => [l.charge.id, l.amount])).toEqual([
      ["c-nov", 4000],
      ["c-dec", 6000],
      ["c-jan", 2000],
    ]);
    expect(plan.toCredit).toBe(0);
    const line = confirmText(screen(state({ ctx, amountText: "120" })))!;
    expect(line).toContain("يناير 2027");
    expect(line).not.toContain("رصيد");
  });

  it("«اختار بنفسي»: the ticks decide which fees are paid, in the order shown; the rest is credit", () => {
    const ctx = context({ charges: [NOV, DEC, JAN] });
    let s = collectReducer(initialCollectState(ctx), { type: "pick", on: true });
    expect(s.pick).toBe(true);
    expect(s.ticked).toEqual([]);
    s = collectReducer(s, { type: "tick", chargeId: "c-jan", on: true });
    s = collectReducer(s, { type: "tick", chargeId: "c-nov", on: true });
    s = collectReducer(s, { type: "tick", chargeId: "c-nov", on: false });
    s = collectReducer(s, { type: "tick", chargeId: "c-dec", on: true });
    expect(planPayment(ctx, 15_000, s.ticked).lines.map((l) => [l.charge.id, l.amount])).toEqual([
      ["c-dec", 6000],
      ["c-jan", 6000],
    ]);

    const line = confirmText(screen({ ...s, amountText: "150" }))!;
    expect(line).toContain("يناير 2027");
    expect(line).not.toContain("نوفمبر 2026");
    expect(line).toContain("30 ج.م");

    const none = confirmText(screen({ ...s, ticked: [], amountText: "50" }))!;
    expect(none).not.toContain("ديسمبر");
    expect(none).toContain("50 ج.م");
  });

  it("in pick mode every open fee has a tick box", () => {
    const ctx = context({ charges: [NOV, DEC, JAN] });
    const html = screen({ ...initialCollectState(ctx), pick: true, ticked: ["c-dec"] });
    expect(html.match(/type="checkbox"/g)?.length).toBe(3);
    expect(html).toContain(c.notDue);
  });
});

describe("the amount", () => {
  it("accepts Arabic digits: «٦٠» is saved as 6000 piasters", async () => {
    vi.mocked(actions.collectPaymentAction).mockResolvedValue({ ok: true, data: { paymentId: PAYMENT, receiptNo: 7 } });
    vi.mocked(actions.collectContextAction).mockResolvedValue({ ok: true, data: context({ charges: [] }) });
    const html = screen(state({ amountText: "٦٠" }));
    expect(html).not.toContain(ar.client.errors.invalidAmount);
    await h.clicks.get(c.save)!();
    await flush();
    expect(actions.collectPaymentAction).toHaveBeenCalledWith({
      studentId: STUDENT,
      amount: 6000,
      chargeIds: undefined,
      note: null,
    });
  });

  it("refuses «60.555» with the money error, and saves nothing", async () => {
    const html = screen(state({ amountText: "60.555" }));
    expect(html).toContain(ar.client.errors.invalidAmount);
    expect(confirmText(html)).toBeNull();
    await h.clicks.get(c.save)?.();
    expect(actions.collectPaymentAction).not.toHaveBeenCalled();
  });

  it("pick mode sends the ticked fees and the note", async () => {
    vi.mocked(actions.collectPaymentAction).mockResolvedValue({ ok: true, data: { paymentId: PAYMENT, receiptNo: 7 } });
    vi.mocked(actions.collectContextAction).mockResolvedValue({ ok: true, data: context({ charges: [] }) });
    screen(state({ amountText: "60", pick: true, ticked: ["c-dec"], note: " أبوها " }));
    await h.clicks.get(c.save)!();
    expect(actions.collectPaymentAction).toHaveBeenCalledWith({
      studentId: STUDENT,
      amount: 6000,
      chargeIds: ["c-dec"],
      note: "أبوها",
    });
  });
});

describe("after saving", () => {
  const done = () => state({ done: { paymentId: PAYMENT, receiptNo: 7, amount: 6000 } });

  it("a successful save leads to the receipt summary", () => {
    const s = collectReducer(state({ amountText: "60" }), {
      type: "saved",
      done: { paymentId: PAYMENT, receiptNo: 7, amount: 6000 },
    });
    expect(s.done).toEqual({ paymentId: PAYMENT, receiptNo: 7, amount: 6000 });
    expect(s.amountText).toBe("");
  });

  it("shows the receipt before the balances are read, and no old balance meanwhile", async () => {
    vi.mocked(actions.collectPaymentAction).mockResolvedValue({ ok: true, data: { paymentId: PAYMENT, receiptNo: 7 } });
    let answer!: (r: { ok: true; data: CollectContext }) => void;
    vi.mocked(actions.collectContextAction).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const from = state({ ctx: context({ owes: 6000 }), amountText: "60" });
    screen(from);
    void h.clicks.get(c.save)!();
    await flush();
    const saved = after(from);
    expect(saved.done?.receiptNo).toBe(7);
    expect(screen(saved)).not.toContain("60 ج.م</bdi></dd>");

    answer({ ok: true, data: context({ charges: [], credit: 1500 }) });
    await flush();
    const read = after(from);
    expect(read.done?.receiptNo).toBe(7);
    expect(screen(read)).toContain("15 ج.م</bdi></dd>");
  });

  it("shows «اطبع» focused; it opens the receipt to print", () => {
    const html = screen(done());
    expect(html).toMatch(new RegExp(`<button[^>]*autofocus=""[^>]*>${ar.client.payments.receipt.print}</button>`));
    expect(html).toContain("7");
    h.clicks.get(ar.client.payments.receipt.print)!();
    expect(open).toHaveBeenCalledWith(`/ar/receipt/${PAYMENT}?print=1`, "_blank");
    expect(receiptHref("en", PAYMENT)).toBe(`/en/receipt/${PAYMENT}?print=1`);
  });

  it("without payments.view there is nothing to print", () => {
    const html = screen(done(), { canPrint: false });
    expect(html).not.toContain(`>${ar.client.payments.receipt.print}</button>`);
  });

  it("«طالب جديد» starts over", () => {
    const html = screen(done());
    expect(html).toContain(`>${c.newStudent}</button>`);
    const s = collectReducer(done(), { type: "reset" });
    expect(s).toEqual(initialCollectState(null));
  });
});

describe("finding the student", () => {
  it("starts with the scan field focused and no student", () => {
    const html = screen(initialCollectState(null), { initial: null });
    expect(html).toMatch(/<input data-scan-field=""[^>]*autofocus=""/);
    expect(html).not.toContain(c.save);
  });

  it("a scanned card loads that student", async () => {
    vi.mocked(actions.findStudentForCollectAction).mockResolvedValue({ ok: true, data: { kind: "found", studentId: STUDENT } });
    vi.mocked(actions.collectContextAction).mockResolvedValue({ ok: true, data: context() });
    screen(initialCollectState(null), { initial: null });
    h.onCode!("M-000123");
    await flush();
    expect(actions.findStudentForCollectAction).toHaveBeenCalledWith("M-000123");
    expect(actions.collectContextAction).toHaveBeenCalledWith(STUDENT);
  });

  it("a refused card says why, as attendance does", () => {
    const html = screen({
      ...initialCollectState(null),
      refusal: { kind: "refused", reason: "lost", studentName: "سلمى أحمد", currentCode: "M-000200" },
    });
    expect(html).toContain(ar.client.attendance.refused.lost);
    expect(html).toContain("M-000200");
  });
});

describe("never the wrong student, never paid twice", () => {
  it("a look-up that finds nobody clears the student shown before", () => {
    const refusal = { kind: "refused", reason: "unknown", studentName: null, currentCode: null } as const;
    const answers: CollectAction[] = [
      { type: "refused", refusal },
      { type: "results", results: [] },
      { type: "lookupFailed", error: { code: "unknown" } },
    ];
    for (const a of answers) {
      const s = collectReducer(state({ amountText: "60" }), a);
      expect(s.ctx, a.type).toBeNull();
      expect(s.amountText, a.type).toBe("");
    }
  });

  it("a double click sends the payment once", async () => {
    vi.mocked(actions.collectPaymentAction).mockResolvedValue({ ok: true, data: { paymentId: PAYMENT, receiptNo: 7 } });
    vi.mocked(actions.collectContextAction).mockResolvedValue({ ok: true, data: context() });
    screen(state({ amountText: "60" }));
    const save = h.clicks.get(c.save)!;
    await Promise.all([save(), save()]);
    expect(actions.collectPaymentAction).toHaveBeenCalledTimes(1);
  });

  it("balances read late from one save never unlock the next save", async () => {
    let balances!: (r: { ok: true; data: CollectContext }) => void;
    vi.mocked(actions.collectContextAction).mockReturnValue(new Promise((resolve) => (balances = resolve)));
    vi.mocked(actions.collectPaymentAction)
      .mockResolvedValueOnce({ ok: true, data: { paymentId: PAYMENT, receiptNo: 7 } })
      .mockReturnValue(new Promise(() => {}));
    screen(state({ amountText: "60" }));
    const save = h.clicks.get(c.save)!;
    void save();
    await flush();
    void save(); // the next payment, still saving
    balances({ ok: true, data: context() });
    await flush();
    void save();
    expect(actions.collectPaymentAction).toHaveBeenCalledTimes(2);
  });

  it("a ticked fee closed meanwhile: the list is read again and its tick goes", async () => {
    vi.mocked(actions.collectPaymentAction).mockResolvedValue({ ok: false, error: { code: "chargeNotOpen" } });
    vi.mocked(actions.collectContextAction).mockResolvedValue({ ok: true, data: context({ charges: [JAN] }) });
    screen(state({ amountText: "60", pick: true, ticked: ["c-dec"] }));
    await h.clicks.get(c.save)!();
    expect(actions.collectContextAction).toHaveBeenCalledWith(STUDENT);
    const s = collectReducer(state({ amountText: "60", pick: true, ticked: ["c-dec", "c-jan"] }), {
      type: "refreshed",
      ctx: context({ charges: [JAN] }),
    });
    expect(s.ticked).toEqual(["c-jan"]);
    expect(s.amountText).toBe("60");
  });

  it.each([
    ["the call throws", () => vi.mocked(actions.collectPaymentAction).mockRejectedValue(new Error("offline"))],
    [
      "the server answers `unknown`",
      () => vi.mocked(actions.collectPaymentAction).mockResolvedValue({ ok: false, error: { code: "unknown" } }),
    ],
  ])("%s while saving: the payment may be in, so it never says to try again", async (_, fail) => {
    fail();
    vi.mocked(actions.collectContextAction).mockResolvedValue({ ok: true, data: context() });
    const from = state({ amountText: "60" });
    screen(from);
    await h.clicks.get(c.save)!();
    const s = after(from);
    expect(s.notice).toBe("unsure");
    expect(s.error).toBeNull();
    expect(s.amountText).toBe("60");
    const html = screen(s);
    expect(html).toContain(c.unsure);
    expect(html).not.toContain(ar.client.errors.unknown);
  });

  it("saveOutcome: a refusal the server is sure of keeps its own message", () => {
    expect(saveOutcome({ ok: false, error: { code: "notFound" } }, 6000)).toEqual({
      type: "saveFailed",
      error: { code: "notFound" },
      notice: null,
    });
    expect(
      saveOutcome({ ok: false, error: { code: "invalid" }, fieldErrors: { note: { code: "tooLong", params: { max: 200 } } } }, 1),
    ).toMatchObject({ error: { code: "tooLong" } });
  });

  it("a read that was overtaken is no longer current", () => {
    const turns = createTurns();
    const reread = turns.take();
    expect(reread()).toBe(true);
    const save = turns.take();
    expect(reread()).toBe(false);
    expect(save()).toBe(true);
    turns.end(); // the page was left
    expect(save()).toBe(false);
  });

  it("balances of another student never replace the one shown", () => {
    const other = { ...context(), student: { ...context().student, id: "other" } };
    const s = state();
    expect(collectReducer(s, { type: "refreshed", ctx: other })).toBe(s);
  });
});

describe("leaving the page and coming back", () => {
  const A = context();
  const C = { ...context({ charges: [NOV] }), student: { ...A.student, id: "c", name: "عمر خالد" } };
  const left = { type: "left", opened: A, missing: false } as const;
  /** A again with nothing typed, its balances waiting to be read. */
  const again = { ...initialCollectState(A), stale: true };

  it("opened for A, another student scanned and an amount typed: A again, nothing typed", () => {
    let s = collectReducer(initialCollectState(A), { type: "loaded", ctx: C });
    s = collectReducer(s, { type: "amount", text: "250" });
    s = collectReducer(s, { type: "pick", on: true });
    s = collectReducer(s, { type: "tick", chargeId: "c-nov", on: true });
    expect(collectReducer(s, left)).toEqual(again);
  });

  it("opened for A, then «طالب جديد»: A again, not an empty screen", () => {
    expect(collectReducer(collectReducer(initialCollectState(A), { type: "reset" }), left)).toEqual(again);
  });

  it("a finished receipt goes, and so does a half-typed payment for A, unsure or not", () => {
    const finished = { ...initialCollectState(A), done: { paymentId: PAYMENT, receiptNo: 7, amount: 6000 } };
    expect(collectReducer(finished, left)).toEqual(again);
    const typing = { ...initialCollectState(A), amountText: "60", note: "x", pick: true, ticked: ["c-dec"] };
    expect(collectReducer(typing, left)).toEqual(again);
    expect(collectReducer({ ...typing, notice: "unsure" }, left)).toEqual(again);
  });

  it("until the balances are read again, no old figure shows and nothing can be saved", async () => {
    const html = screen({ ...again, amountText: "60" });
    expect(html).not.toContain("ج.م");
    expect(html).toContain("—");
    expect(confirmText(html)).toBeNull();
    expect(html).toMatch(new RegExp(`<button[^>]*disabled=""[^>]*>${c.save}</button>`));
    expect(html).toMatch(new RegExp(`<button[^>]*disabled=""[^>]*>${c.chips.owes}</button>`));
    await h.clicks.get(c.save)!();
    expect(actions.collectPaymentAction).not.toHaveBeenCalled();
    // Not "no open fees" either: that isn't known yet.
    expect(screen({ ...again, ctx: context({ charges: [] }) })).not.toContain(c.noCharges);

    const read = collectReducer({ ...again, amountText: "60" }, { type: "refreshed", ctx: context({ charges: [NOV] }) });
    const now = screen(read);
    expect(now).toContain("40 ج.م</bdi></dd>");
    expect(now).not.toMatch(new RegExp(`<button[^>]*disabled=""[^>]*>${c.save}</button>`));
  });

  it("shown again, it reads the opened student, whoever was on screen", async () => {
    vi.mocked(actions.collectContextAction).mockResolvedValue({ ok: true, data: context({ charges: [NOV] }) });
    const from = { ...initialCollectState(C), amountText: "250" };
    screen(from, { initial: A });
    show()();
    expect(actions.collectContextAction).not.toHaveBeenCalled();
    show();
    await flush();
    expect(actions.collectContextAction).toHaveBeenCalledExactlyOnceWith(STUDENT);
    expect(after(from)).toEqual(initialCollectState(context({ charges: [NOV] })));
  });

  it("when they can't be read it says so, keeps the old figures hidden and offers a retry", async () => {
    vi.mocked(actions.collectContextAction).mockRejectedValueOnce(new Error("offline"));
    const from = initialCollectState(A);
    screen(from);
    show()();
    show();
    await flush();
    const failed = after(from);
    expect(failed.stale).toBe(true);
    const html = screen(failed);
    expect(html).toContain(c.balancesFailed);
    expect(html).not.toContain("ج.م");

    h.dispatched.length = 0;
    vi.mocked(actions.collectContextAction).mockResolvedValue({ ok: true, data: A });
    h.clicks.get(c.balancesRetry)!();
    expect(screen(after(failed))).not.toContain(c.balancesFailed); // reading again
    await flush();
    expect(after(failed)).toEqual(initialCollectState(A));
  });

  it("the same on the receipt, and after a save that may be in", () => {
    const failed = { type: "balancesFailed", studentId: STUDENT } as const;
    const receipt = collectReducer(
      { ...state(), done: { paymentId: PAYMENT, receiptNo: 7, amount: 6000 }, stale: true },
      failed,
    );
    expect(screen(receipt)).toContain(c.balancesFailed);
    const unsure = collectReducer(state({ amountText: "60", notice: "unsure" }), failed);
    expect(unsure).toMatchObject({ stale: true, notice: "unsure" });
    const other = initialCollectState(C);
    expect(collectReducer(other, failed)).toBe(other);
  });

  it("opened with no student: starts empty", () => {
    expect(collectReducer(state({ amountText: "60" }), { type: "left", opened: null, missing: false })).toEqual(
      initialCollectState(null),
    );
  });
});

describe("a save that finishes after the page was left", () => {
  const leaveMidSave = async (res: Awaited<ReturnType<typeof actions.collectPaymentAction>>) => {
    let answer!: (r: typeof res) => void;
    vi.mocked(actions.collectPaymentAction).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    vi.mocked(actions.collectContextAction).mockResolvedValue({ ok: true, data: context() });
    const from = state({ amountText: "60" });
    screen(from, { initial: null });
    const leave = show();
    const saving = h.clicks.get(c.save)!();
    leave();
    answer(res);
    await saving;
    return after(from);
  };
  const toastText = (fn: typeof toast.error) =>
    renderToStaticMarkup(createElement("p", null, vi.mocked(fn).mock.calls[0][0] as never)).replace(/<[^>]+>/g, "");

  it("says whose payment it was and how much, and reads nobody's balances", async () => {
    const s = await leaveMidSave({ ok: true, data: { paymentId: PAYMENT, receiptNo: 7 } });
    const text = toastText(toast.success);
    for (const part of ["سلمى أحمد", "60 ج.م", "7"]) expect(text).toContain(part);
    expect(s).toEqual(initialCollectState(null));
    expect(actions.collectContextAction).not.toHaveBeenCalled();
  });

  it("an unsure one names the student and stays until it is dismissed", async () => {
    await leaveMidSave({ ok: false, error: { code: "unknown" } });
    const text = toastText(toast.error);
    for (const part of ["سلمى أحمد", "60 ج.م", c.unsure]) expect(text).toContain(part);
    expect(vi.mocked(toast.error).mock.calls[0][1]).toMatchObject({
      duration: Infinity,
      action: { label: c.dismiss },
    });
  });

  it("a refused one names the student too", async () => {
    await leaveMidSave({ ok: false, error: { code: "notFound" } });
    const text = toastText(toast.error);
    for (const part of ["سلمى أحمد", "60 ج.م", ar.client.errors.notFound]) expect(text).toContain(part);
  });
});

describe("a card scanned while saving", () => {
  it("asks to scan it again, during the save and on the receipt", async () => {
    let answer!: (r: { ok: true; data: { paymentId: string; receiptNo: number } }) => void;
    vi.mocked(actions.collectPaymentAction).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    vi.mocked(actions.collectContextAction).mockResolvedValue({ ok: true, data: context() });
    const from = state({ amountText: "60" });
    screen(from);
    const saving = h.clicks.get(c.save)!();
    h.onCode!("M-000200");
    expect(actions.findStudentForCollectAction).not.toHaveBeenCalled();
    expect(screen(after(from))).toContain(c.scanAgain);
    answer({ ok: true, data: { paymentId: PAYMENT, receiptNo: 7 } });
    await saving;
    const s = after(from);
    expect(s.done?.receiptNo).toBe(7);
    expect(screen(s)).toContain(c.scanAgain);
    expect(collectReducer(s, { type: "loaded", ctx: context() }).missedScan).toBe(false);
    expect(toast.error).not.toHaveBeenCalled();
  });
});

describe("«ضيف»: an optional requirement", () => {
  const TRIP = { requirementId: "r-trip", title: "رحلة المتحف", amount: 25_000, dueDate: "2026-12-20" };
  const BOOK = { requirementId: "r-book", title: "كتاب المراجعة", amount: 5000, dueDate: "2026-12-25" };
  const add = (o: { title: string }) => c.offers.addOf.replace("{title}", o.title);
  const tripCharge: ChargeRow = {
    ...row({ id: "c-trip", period: "2026-12" }),
    kind: "requirement",
    label: { period: null, groupName: null, title: TRIP.title },
    amount: 25_000,
    remaining: 25_000,
  };
  const before = () => context({ charges: [NOV, DEC], offers: [TRIP, BOOK] });
  const ticked = () => context({ charges: [NOV, DEC, tripCharge], offers: [BOOK] });
  const typed = () =>
    state({ ctx: before(), amountText: "250", pick: true, ticked: ["c-dec"], note: "أبوها" });
  const click = async (o: { title: string }) => {
    void h.clicks.get(add(o))!();
    await flush();
  };
  const text = (html: string) => html.replace(/<[^>]+>/g, "");
  const isDisabled = (html: string, label: string) => {
    const tag = new RegExp(`<button[^>]*(aria-label="${label}")[^>]*>|<button[^>]*>(?=${label}</button>)`).exec(html);
    return tag![0].includes('disabled=""');
  };
  /** Effects as the browser runs them, with no keys to listen to. */
  const showPage = () => {
    vi.stubGlobal("document", { addEventListener: vi.fn(), removeEventListener: vi.fn(), querySelector: vi.fn() });
    return show();
  };

  it("lists what the student can be added to, with the amount; nothing without any", () => {
    const html = screen(state({ ctx: before() }));
    expect(html).toContain(c.offers.title);
    for (const o of [TRIP, BOOK]) expect(html).toContain(o.title);
    expect(html).toContain("250 ج.م");
    expect(screen(state())).not.toContain(c.offers.title);
  });

  it("ticks the student once on a double click, then the new fee can be collected; what was chosen stays", async () => {
    vi.mocked(optInAction).mockResolvedValue({ ok: true, data: undefined });
    vi.mocked(actions.collectContextAction).mockResolvedValue({ ok: true, data: ticked() });
    const from = typed();
    screen(from);
    const press = h.clicks.get(add(TRIP))!;
    void press();
    void press();
    await flush();
    expect(optInAction).toHaveBeenCalledExactlyOnceWith(TRIP.requirementId, STUDENT);
    const s = after(from);
    expect(s).toEqual({ ...from, ctx: ticked() });
    const html = screen(s);
    expect(html).toContain(TRIP.title);
    expect(h.clicks.has(add(BOOK))).toBe(true);
    expect(html.match(/type="checkbox"/g)).toHaveLength(3);
  });

  it("no payment can be saved while it is being added, nor anything added while one is saved", async () => {
    vi.mocked(optInAction).mockReturnValue(new Promise(() => {}));
    screen(typed());
    await click(TRIP);
    await h.clicks.get(c.save)!();
    expect(actions.collectPaymentAction).not.toHaveBeenCalled();

    h.clicks.clear();
    vi.mocked(optInAction).mockClear();
    vi.mocked(actions.collectPaymentAction).mockReturnValue(new Promise(() => {}));
    screen(typed());
    void h.clicks.get(c.save)!();
    await click(TRIP);
    expect(actions.collectPaymentAction).toHaveBeenCalledTimes(1);
    expect(optInAction).not.toHaveBeenCalled();
  });

  it("a card scanned meanwhile asks to be scanned again", async () => {
    vi.mocked(optInAction).mockReturnValue(new Promise(() => {}));
    const from = typed();
    screen(from);
    await click(TRIP);
    h.onCode!("M-000200");
    expect(actions.findStudentForCollectAction).not.toHaveBeenCalled();
    expect(after(from).missedScan).toBe(true);
  });

  it.each([
    ["the call throws", () => vi.mocked(optInAction).mockRejectedValue(new Error("offline"))],
    ["the server answers `unknown`", () => vi.mocked(optInAction).mockResolvedValue({ ok: false, error: { code: "unknown" } })],
  ])("%s: it may be added, so it says to look for it and reads the fees again", async (_, fail) => {
    fail();
    vi.mocked(actions.collectContextAction).mockResolvedValue({ ok: true, data: ticked() });
    const from = typed();
    screen(from);
    await click(TRIP);
    const s = after(from);
    expect(s.ctx).toEqual(ticked());
    expect(s).toMatchObject({ amountText: "250", ticked: ["c-dec"], note: "أبوها" });
    const html = screen(s);
    expect(text(html)).toContain(`${TRIP.title}: ${c.offers.unsure}`);
    expect(html).not.toContain(ar.client.errors.unknown);
  });

  it("when the fees can't be read after it, nothing can be added or saved", async () => {
    vi.mocked(optInAction).mockRejectedValue(new Error("offline"));
    vi.mocked(actions.collectContextAction).mockRejectedValue(new Error("offline"));
    const from = typed();
    screen(from);
    await click(TRIP);
    const s = after(from);
    expect(s).toMatchObject({ stale: true, balancesFailed: true });
    const html = screen(s);
    expect(html).not.toContain("ج.م");
    expect(isDisabled(html, add(TRIP))).toBe(true);
    expect(isDisabled(html, c.save)).toBe(true);
    vi.mocked(optInAction).mockClear();
    await click(TRIP);
    expect(optInAction).not.toHaveBeenCalled();
  });

  it("a refusal says why, by the requirement's name; the next one that works clears it", async () => {
    vi.mocked(optInAction).mockResolvedValue({ ok: false, error: { code: "notInTarget" } });
    vi.mocked(actions.collectContextAction).mockResolvedValue({ ok: true, data: before() });
    const from = typed();
    screen(from);
    await click(TRIP);
    const s = after(from);
    expect(text(screen(s))).toContain(`${TRIP.title}: ${ar.client.errors.notInTarget}`);

    h.dispatched.length = 0;
    vi.mocked(optInAction).mockResolvedValue({ ok: true, data: undefined });
    await click(TRIP);
    expect(after(s).offerProblem).toBeNull();
  });

  it("never clears the warning that a payment may be saved", async () => {
    vi.mocked(optInAction).mockResolvedValue({ ok: true, data: undefined });
    vi.mocked(actions.collectContextAction).mockResolvedValue({ ok: true, data: context({ charges: [tripCharge] }) });
    const from = { ...typed(), notice: "unsure" as const };
    screen(from);
    await click(TRIP);
    expect(screen(after(from))).toContain(c.unsure);
  });

  it("a tick that goes because its fee was closed meanwhile is said", () => {
    const s = collectReducer(typed(), { type: "refreshed", ctx: context({ charges: [NOV, tripCharge] }) });
    expect(s).toMatchObject({ ticked: [], notice: "refreshed", amountText: "250" });
    expect(screen(s)).toContain(c.refreshed);
    // Nothing dropped, nothing said.
    expect(collectReducer(typed(), { type: "refreshed", ctx: ticked() }).notice).toBeNull();
  });

  it("the page left meanwhile: a toast names the student and the requirement; nobody's fees are read", async () => {
    let answer!: (r: { ok: false; error: { code: "unknown" } }) => void;
    vi.mocked(optInAction).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const from = typed();
    screen(from, { initial: null });
    const leave = showPage();
    await click(TRIP);
    leave();
    answer({ ok: false, error: { code: "unknown" } });
    await flush();
    const said = text(renderToStaticMarkup(createElement("p", null, vi.mocked(toast.error).mock.calls[0][0] as never)));
    for (const part of ["سلمى أحمد", TRIP.title, c.offers.unsure]) expect(said).toContain(part);
    expect(vi.mocked(toast.error).mock.calls[0][1]).toMatchObject({ duration: Infinity });
    expect(actions.collectContextAction).not.toHaveBeenCalled();
    expect(after(from)).toEqual(initialCollectState(null));
  });

  it("another student scanned right after: the first one's fees never replace theirs", async () => {
    vi.mocked(optInAction).mockResolvedValue({ ok: true, data: undefined });
    let fees!: (r: { ok: true; data: CollectContext }) => void;
    const other = { ...context({ charges: [JAN] }), student: { ...context().student, id: "other", name: "عمر خالد" } };
    vi.mocked(actions.collectContextAction)
      .mockReturnValueOnce(new Promise((resolve) => (fees = resolve)))
      .mockResolvedValue({ ok: true, data: other });
    vi.mocked(actions.findStudentForCollectAction).mockResolvedValue({ ok: true, data: { kind: "found", studentId: "other" } });
    const from = typed();
    screen(from);
    await click(TRIP);
    h.onCode!("M-000200");
    await flush();
    fees({ ok: true, data: ticked() });
    await flush();
    expect(after(from)).toEqual(initialCollectState(other));
  });
});

describe("keys on the receipt panel", () => {
  const press = (keys: ReturnType<typeof createPanelKeys>, key: string, at: number, over: { repeat?: boolean } = {}) => {
    const preventDefault = vi.fn();
    const e = { key, repeat: false, ctrlKey: false, metaKey: false, altKey: false, preventDefault, ...over };
    keys(e, at);
    return preventDefault;
  };

  it("Enter alone is left to the focused button; a held Enter is ignored", () => {
    const scan = vi.fn();
    const keys = createPanelKeys(scan);
    expect(press(keys, "Enter", 0)).not.toHaveBeenCalled();
    expect(press(keys, "Enter", 30, { repeat: true })).toHaveBeenCalled();
    expect(scan).not.toHaveBeenCalled();
  });

  it("a scanned card is the next student, not a print", () => {
    const scan = vi.fn();
    const keys = createPanelKeys(scan);
    [..."M-000200"].forEach((k, i) => press(keys, k, i * 10));
    expect(press(keys, "Enter", 90)).toHaveBeenCalled();
    expect(scan).toHaveBeenCalledExactlyOnceWith("M-000200");
    // The next Enter prints again.
    expect(press(keys, "Enter", 200)).not.toHaveBeenCalled();
  });

  it("a key pressed long before Enter, or a shortcut, is not a scan", () => {
    const scan = vi.fn();
    const keys = createPanelKeys(scan);
    press(keys, "x", 0);
    expect(press(keys, "Enter", 5000)).not.toHaveBeenCalled();
    keys({ key: "c", repeat: false, ctrlKey: true, metaKey: false, altKey: false, preventDefault: vi.fn() }, 6000);
    expect(press(keys, "Enter", 6010)).not.toHaveBeenCalled();
    expect(scan).not.toHaveBeenCalled();
  });
});

describe("a student who isn't in this branch", () => {
  it("says so until a student is loaded", () => {
    const html = render(createElement(CollectScreen, { initial: null, missing: true, canSearch: true, canPrint: true }));
    expect(html).toContain(c.notFound);
    const s = collectReducer(initialCollectState(null, true), { type: "loaded", ctx: context() });
    expect(screen(s)).not.toContain(c.notFound);
    expect(collectReducer(s, { type: "reset" }).missing).toBe(false);
  });
});

describe("searching by name", () => {
  it("text that isn't a card code searches the students; without students.view it is read as a card", async () => {
    vi.mocked(searchStudentsAction).mockResolvedValue({ ok: true, data: { exact: null, results: [] } });
    vi.mocked(actions.findStudentForCollectAction).mockResolvedValue({
      ok: true,
      data: { kind: "refused", reason: "invalid", studentName: null, currentCode: null },
    });
    screen(initialCollectState(null));
    h.onCode!("سلمى");
    await flush();
    expect(searchStudentsAction).toHaveBeenCalledWith("سلمى");
    expect(actions.findStudentForCollectAction).not.toHaveBeenCalled();

    screen(initialCollectState(null), { canSearch: false });
    h.onCode!("سلمى");
    await flush();
    expect(actions.findStudentForCollectAction).toHaveBeenCalledWith("سلمى");
  });

  it("choosing a result loads that student", async () => {
    vi.mocked(actions.collectContextAction).mockResolvedValue({ ok: true, data: context() });
    const html = screen({
      ...initialCollectState(null),
      results: [{ id: STUDENT, code: "M-000123", fullName: "سلمى أحمد", levelName: "تالتة", levelNameEn: null }],
    });
    expect(html).toContain(c.results);
    await h.clicks.get("سلمى أحمدM-000123تالتة")!();
    await flush();
    expect(actions.collectContextAction).toHaveBeenCalledWith(STUDENT);
  });
});
