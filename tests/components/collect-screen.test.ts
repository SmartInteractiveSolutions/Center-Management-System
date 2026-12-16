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
}));

vi.mock("server-only", () => ({}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/app/[lang]/(admin)/admin/payments/actions", () => ({
  findStudentForCollectAction: vi.fn(),
  collectContextAction: vi.fn(),
  collectPaymentAction: vi.fn(),
}));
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

import * as actions from "@/app/[lang]/(admin)/admin/payments/actions";
import { searchStudentsAction } from "@/app/[lang]/(admin)/admin/search-actions";
import {
  CollectScreen,
  collectReducer,
  initialCollectState,
  planPayment,
  receiptHref,
  type CollectAction,
  type CollectState,
} from "@/components/payments/CollectScreen";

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
    ...rest,
  };
};

const DEC = row({ id: "c-dec", period: "2026-12" });
const NOV = row({ id: "c-nov", period: "2026-11", paid: 2000, remaining: 4000, status: "partial" });
const JAN = row({ id: "c-jan", period: "2027-01", due: false });

function context(over: { charges?: ChargeRow[]; owes?: number; credit?: number; monthlyFees?: number } = {}): CollectContext {
  const charges = over.charges ?? [DEC];
  const dueNow = charges.filter((x) => x.due).reduce((s, x) => s + x.remaining, 0);
  return {
    student: { id: STUDENT, name: "سلمى أحمد", code: "M-000123", active: true, groups: [GROUP] },
    ledger: { charges, credit: over.credit ?? 0, dueNow, owes: over.owes ?? dueNow },
    monthlyFees: over.monthlyFees ?? 6000,
    thisMonthRemaining: charges.filter((x) => x.label.period === "2026-12").reduce((s, x) => s + x.remaining, 0),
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

const flush = () => new Promise<void>((r) => setTimeout(r, 0));
const open = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  h.clicks.clear();
  h.onCode = null;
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
      ctx: context({ charges: [] }),
    });
    expect(s.done).toEqual({ paymentId: PAYMENT, receiptNo: 7, amount: 6000 });
    expect(s.ctx?.ledger.owes).toBe(0);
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

  it("no answer while saving: says the payment may be in, not to try again", async () => {
    vi.mocked(actions.collectPaymentAction).mockRejectedValue(new Error("offline"));
    vi.mocked(actions.collectContextAction).mockRejectedValue(new Error("offline"));
    screen(state({ amountText: "60" }));
    await h.clicks.get(c.save)!();
    expect(actions.collectPaymentAction).toHaveBeenCalledTimes(1);
    expect(screen(state({ amountText: "60", notice: "unsure" }))).toContain(c.unsure);
  });

  it("leaving the page clears a finished receipt, not a half-typed payment", () => {
    const finished = state({ done: { paymentId: PAYMENT, receiptNo: 7, amount: 6000 } });
    expect(collectReducer(finished, { type: "left", opened: null })).toEqual(initialCollectState(null));
    const typing = state({ amountText: "60" });
    expect(collectReducer(typing, { type: "left", opened: null })).toBe(typing);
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
