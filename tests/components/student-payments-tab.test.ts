import { createElement, type ComponentProps, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { Fix, FixInput } from "@/components/payments/FixDialogs";
import type { ChargeRow } from "@/server/payments/ledger";
import type { StudentMoney } from "@/server/payments/student-money";

// Static rendering runs no effects and no clicks: buttons keep their handler by label, the fix
// dialog keeps its submit, and what the tab dispatches is folded over its reducer, as in the
// collect screen's test.
const h = vi.hoisted(() => ({
  clicks: new Map<string, () => unknown>(),
  submit: null as null | ((input: unknown) => unknown),
  close: null as null | (() => void),
  dispatched: [] as unknown[],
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
      const [s] = react.useReducer(reducer, initial) as unknown as [unknown];
      return [s, (a: unknown) => void h.dispatched.push(a)];
    },
  };
});
vi.mock("server-only", () => ({}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/app/[lang]/(admin)/admin/payments/actions", () => ({
  studentMoneyAction: vi.fn(),
  voidPaymentAction: vi.fn(),
  waiveChargeAction: vi.fn(),
  adjustChargeAction: vi.fn(),
  refundCreditAction: vi.fn(),
}));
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
    Button: ({ children, onClick, asChild, ...rest }: { children?: unknown; onClick?: () => unknown } & Record<string, unknown>) => {
      if (asChild) return children as never;
      const key = typeof rest["aria-label"] === "string" ? (rest["aria-label"] as string) : text(children);
      if (onClick) h.clicks.set(key, onClick);
      const attrs = { ...rest };
      for (const k of ["variant", "size"]) delete attrs[k];
      return createElement("button", attrs, children as never);
    },
  };
});
// The popup in place, and only when open: a portal renders nothing in static markup.
vi.mock("@/components/ui/dialog", async () => {
  const { createElement } = await import("react");
  const part = (tag: string) => ({ children }: { children?: unknown }) => createElement(tag, null, children as never);
  return {
    Dialog: ({ open, children }: { open: boolean; children?: unknown }) =>
      open ? createElement("div", { role: "dialog" }, children as never) : null,
    DialogContent: part("div"),
    DialogHeader: part("div"),
    DialogFooter: part("div"),
    DialogTitle: part("h2"),
    DialogDescription: part("p"),
  };
});
vi.mock("@/components/payments/FixDialogs", async (original) => {
  const { createElement } = await import("react");
  const real = await original<typeof import("@/components/payments/FixDialogs")>();
  return {
    ...real,
    FixDialog: (props: ComponentProps<typeof real.FixDialog>) => {
      h.submit = props.onSubmit as (input: unknown) => unknown;
      h.close = props.onClose;
      return createElement(real.FixDialog, props);
    },
  };
});

import { toast } from "sonner";
import * as actions from "@/app/[lang]/(admin)/admin/payments/actions";
import { readFix } from "@/components/payments/FixDialogs";
import {
  StudentPaymentsTab,
  initialMoneyState,
  moneyReducer,
  type MoneyAction,
  type MoneyState,
} from "@/components/payments/StudentPaymentsTab";

const STUDENT = { id: "22222222-2222-4222-8222-222222222222", name: "سلمى أحمد", deleted: false };
const PAYMENT = "44444444-4444-4444-8444-444444444444";
const VOIDED = "55555555-5555-4555-8555-555555555555";
const GROUP = "تالتة ثانوي – رياضيات – 4:00 م – السبت – أ. أحمد سمير";
const p = ar.client.payments;
const ALL = { add: true, edit: true, delete: true };

const row = (id: string, period: string, over: Partial<ChargeRow> = {}): ChargeRow => ({
  id,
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
  ...over,
});
const JAN = row("c-jan", "2027-01", { due: false });
const DEC = row("c-dec", "2026-12");
const NOV = row("c-nov", "2026-11", { paid: 2000, remaining: 4000, status: "partial" });
const OCT = row("c-oct", "2026-10", { paid: 6000, remaining: 0, status: "paid" });
const SEP = row("c-sep", "2026-09", { remaining: 0, status: "waived" });

const money = (over: { charges?: ChargeRow[]; owes?: number; credit?: number } = {}): StudentMoney => ({
  ledger: {
    charges: over.charges ?? [JAN, DEC, NOV, OCT, SEP],
    credit: over.credit ?? 1500,
    dueNow: over.owes ?? 10_000,
    owes: over.owes ?? 10_000,
  },
  receipts: [
    { paymentId: PAYMENT, receiptNo: 12, receivedAt: "2026-12-14T08:00:00.000Z", amount: 8000, receivedBy: "منى", voided: false },
    { paymentId: VOIDED, receiptNo: 11, receivedAt: "2026-12-13T08:00:00.000Z", amount: 7000, receivedBy: null, voided: true },
  ],
  refunds: [{ amount: 500, reason: "مسافر", at: "2026-12-14T09:00:00.000Z", by: "منى" }],
});

const DICTS = { ar, en } as const;
const render = (el: ReactElement, locale: keyof typeof DICTS = "ar") =>
  renderToStaticMarkup(
    createElement(I18nProvider, { locale, t: DICTS[locale].client } as ComponentProps<typeof I18nProvider>, el),
  )
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&");

const tab = (
  s: MoneyState = initialMoneyState(money()),
  props: Partial<ComponentProps<typeof StudentPaymentsTab>> = {},
  locale: keyof typeof DICTS = "ar",
) =>
  render(
    createElement(StudentPaymentsTab, {
      student: STUDENT,
      money: s.money,
      rights: ALL,
      chooseBranch: false,
      initialState: s,
      ...props,
    }),
    locale,
  );

/** The state `from` ends in after everything the tab dispatched. */
const after = (from: MoneyState) => (h.dispatched as MoneyAction[]).reduce(moneyReducer, from);
const textOf = (html: string) => html.replace(/<[^>]+>/g, "");
const toastText = (fn: typeof toast.error) =>
  textOf(renderToStaticMarkup(createElement("p", null, vi.mocked(fn).mock.calls[0][0] as never)));
const disabled = (html: string, label: string) =>
  new RegExp(`<button[^>]*disabled=""[^>]*>${label}</button>`).test(html);
/** The page shown: runs the effects of the last render. Returns "leave the page". */
const show = () => {
  const cleanups = [...h.layout, ...h.effects].map((fn) => fn());
  return () => cleanups.forEach((fn) => typeof fn === "function" && fn());
};
const flush = () => new Promise<void>((r) => setTimeout(r, 0));

const voidFix: Fix = { kind: "void", paymentId: PAYMENT, receiptNo: 12, amount: 8000 };
const waiveFix: Fix = { kind: "waive", charge: NOV };
const adjustFix: Fix = { kind: "adjust", charge: NOV };
const refundFix: Fix = { kind: "refund", credit: 1500 };
const withFix = (fix: Fix) => moneyReducer(initialMoneyState(money()), { type: "open", fix });
const submit = (input: FixInput) => h.submit!(input) as Promise<void>;

beforeEach(() => {
  vi.clearAllMocks();
  h.clicks.clear();
  h.submit = null;
  h.close = null;
  h.dispatched.length = 0;
  h.layout.length = 0;
  h.effects.length = 0;
  vi.mocked(actions.studentMoneyAction).mockResolvedValue({ ok: true, data: money({ owes: 6000, credit: 0 }) });
});

describe("what the tab shows", () => {
  it("«عليه» and «رصيد», each fee with its status, the receipts and the refunds", () => {
    const html = tab();
    expect(html).toMatch(/<dt[^>]*>عليه<\/dt><dd[^>]*><bdi>100 ج\.م<\/bdi><\/dd>/);
    expect(html).toMatch(/<dt[^>]*>رصيد<\/dt><dd[^>]*><bdi>15 ج\.م<\/bdi><\/dd>/);
    for (const s of Object.values(p.student.status)) expect(html, s).toContain(s);
    expect(html.indexOf("يناير 2027")).toBeLessThan(html.indexOf("سبتمبر 2026"));
    // Receipts: number, reprint link, who, the cancelled one marked.
    expect(html).toContain(`href="/ar/receipt/${PAYMENT}"`);
    expect(html).toContain(`href="/ar/receipt/${PAYMENT}?print=1"`);
    expect(html).toContain("<bdi>منى</bdi>");
    expect(html.match(new RegExp(p.list.voided, "g"))?.length).toBe(1);
    expect(html).toContain("مسافر");
    expect(html).toContain("5 ج.م");
  });

  it("a forgiven fee says why, unless the money has to be read again", () => {
    const reason = ar.payments.changedGroupReason;
    const state = initialMoneyState(money({ charges: [DEC, { ...SEP, waiveReason: reason }] }));
    expect(tab(state)).toContain(`<bdi>${reason}</bdi>`);
    expect(tab(moneyReducer(state, { type: "rereading" }))).not.toContain(reason);
  });

  it("a student with nothing yet", () => {
    const html = tab(initialMoneyState({ ledger: { charges: [], credit: 0, dueNow: 0, owes: 0 }, receipts: [], refunds: [] }));
    expect(html).toContain(p.student.noFees);
    expect(html).toContain(p.student.noReceipts);
    expect(html).not.toContain(p.student.refundsTitle);
    expect(html).not.toContain(p.fix.refund.action);
  });

  it("in English", () => {
    const html = tab(undefined, {}, "en");
    expect(html).toContain("December 2026");
    expect(html).toContain(en.client.payments.student.collect);
  });
});

describe("the actions by permission", () => {
  it("«حصّل» links to the collect screen for this student, with payments.add only", () => {
    const href = `href="/ar/admin/payments/collect?student=${STUDENT.id}"`;
    expect(tab()).toContain(href);
    expect(tab(undefined, { rights: { ...ALL, add: false } })).not.toContain("/admin/payments/collect");
    // The collect screen refuses a deleted student.
    expect(tab(undefined, { student: { ...STUDENT, deleted: true } })).not.toContain("/admin/payments/collect");
  });

  it("cancel and refund need payments.delete; a cancelled receipt has no cancel", () => {
    const html = tab();
    expect(html).toContain(`aria-label="الغي: إيصال رقم 12"`);
    expect(html).not.toContain(`aria-label="الغي: إيصال رقم 11"`);
    expect(html).toContain(p.fix.refund.action);
    const without = tab(undefined, { rights: { ...ALL, delete: false } });
    expect(without).not.toContain(`>${p.fix.void.action}<`);
    expect(without).not.toContain(p.fix.refund.action);
  });

  it("forgive and change need payments.edit; only what is left can be forgiven, a forgiven fee can't change", () => {
    const html = tab();
    expect(html.match(new RegExp(`>${p.fix.waive.action}<`, "g"))?.length).toBe(3); // Jan, Dec, Nov
    expect(html.match(new RegExp(`>${p.fix.adjust.action}<`, "g"))?.length).toBe(4); // and paid October
    const without = tab(undefined, { rights: { ...ALL, edit: false } });
    expect(without).not.toContain(`>${p.fix.waive.action}<`);
    expect(without).not.toContain(`>${p.fix.adjust.action}<`);
  });

  it("in «All branches» it asks for a branch", () => {
    const html = tab(undefined, { rights: { add: false, edit: false, delete: false }, chooseBranch: true });
    expect(html).toContain(p.student.chooseBranch);
    expect(tab()).not.toContain(p.student.chooseBranch);
  });
});

describe("the fix dialog", () => {
  it("each kind says what it does, to whom and how much", () => {
    const v = tab(withFix(voidFix));
    expect(textOf(v)).toContain("إيصال سلمى أحمد بمبلغ 80 ج.م");
    const w = tab(withFix(waiveFix));
    expect(textOf(w)).toContain("هتسامح سلمى أحمد في الباقي: 40 ج.م");
    expect(w).toContain("المسامحة مينفعش ترجع");
    expect(textOf(tab(withFix(adjustFix)))).toContain("المبلغ دلوقتي 60 ج.م، واتدفع منه 20 ج.م");
    expect(textOf(tab(withFix(refundFix)))).toContain("رصيد سلمى أحمد: 15 ج.م");
    expect(tab()).not.toContain('role="dialog"');
  });

  it("opens empty, with its submit disabled", () => {
    const html = tab(withFix(adjustFix));
    expect([...html.matchAll(/<input[^>]*value="([^"]*)"/g)].map((m) => m[1])).toEqual(["", ""]);
    expect(disabled(html, p.fix.adjust.submit)).toBe(true);
  });

  it("readFix: the reason is needed, the amount must read and be in range", () => {
    expect(readFix(voidFix, "", "  غلطة ")).toEqual({ input: { amount: null, reason: "غلطة" }, amountError: null });
    expect(readFix(voidFix, "", "   ").input).toBeNull();
    expect(readFix(adjustFix, "٥٠", "خصم")).toEqual({ input: { amount: 5000, reason: "خصم" }, amountError: null });
    expect(readFix(adjustFix, "", "خصم")).toEqual({ input: null, amountError: null });
    expect(readFix(adjustFix, "5.555", "خصم")).toEqual({ input: null, amountError: { code: "invalidAmount" } });
    expect(readFix(adjustFix, "0", "خصم").amountError).toEqual({ code: "invalidAmount" });
    expect(readFix(adjustFix, "19.99", "خصم").amountError).toEqual({ code: "belowPaid" });
    expect(readFix(adjustFix, "20", "خصم").input).toEqual({ amount: 2000, reason: "خصم" });
    expect(readFix(refundFix, "15.01", "مسافر").amountError).toEqual({ code: "overCredit" });
    expect(readFix(refundFix, "15", "مسافر").input).toEqual({ amount: 1500, reason: "مسافر" });
  });
});

describe("running a fix", () => {
  const ok = { ok: true as const, data: undefined };
  const forgave = { ok: true as const, data: 4000 };

  it("calls its action with the amount and the reason", async () => {
    for (const a of [actions.voidPaymentAction, actions.adjustChargeAction, actions.refundCreditAction]) {
      vi.mocked(a as typeof actions.voidPaymentAction).mockResolvedValue(ok);
    }
    vi.mocked(actions.waiveChargeAction).mockResolvedValue(forgave);
    tab(withFix(voidFix));
    await submit({ amount: null, reason: "غلطة" });
    expect(actions.voidPaymentAction).toHaveBeenCalledWith(PAYMENT, "غلطة");
    tab(withFix(waiveFix));
    await submit({ amount: null, reason: "ظروف" });
    expect(actions.waiveChargeAction).toHaveBeenCalledWith("c-nov", "ظروف");
    tab(withFix(adjustFix));
    await submit({ amount: 5000, reason: "خصم" });
    expect(actions.adjustChargeAction).toHaveBeenCalledWith("c-nov", 5000, "خصم");
    tab(withFix(refundFix));
    await submit({ amount: 1000, reason: "مسافر" });
    expect(actions.refundCreditAction).toHaveBeenCalledWith(STUDENT.id, 1000, "مسافر");
  });

  it("done: the dialog closes, the student's money is read again, and nothing can be fixed on the old figures meanwhile", async () => {
    vi.mocked(actions.voidPaymentAction).mockResolvedValue(ok);
    let answer!: (r: { ok: true; data: StudentMoney }) => void;
    vi.mocked(actions.studentMoneyAction).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const from = withFix(voidFix);
    tab(from);
    const running = submit({ amount: null, reason: "غلطة" });
    await flush();
    expect(toastText(toast.success)).toBe("سلمى أحمد · اتلغى إيصال رقم 12 (80 ج.م)");
    const meanwhile = after(from);
    expect(meanwhile).toMatchObject({ fix: null, stale: true, problem: null });
    const html = tab(meanwhile);
    expect(html).not.toContain("100 ج.م");
    expect(html).not.toMatch(/<button(?![^>]*disabled="")/);

    answer({ ok: true, data: money({ owes: 6000, credit: 0 }) });
    await running;
    const read = after(from);
    expect(read).toMatchObject({ stale: false, money: { ledger: { owes: 6000 } } });
    expect(tab(read)).toContain("<bdi>60 ج.م</bdi></dd>");
  });

  it("forgiven: the message has the amount the server forgave, not the one the dialog opened with", async () => {
    vi.mocked(actions.waiveChargeAction).mockResolvedValue({ ok: true, data: 1000 });
    tab(withFix(waiveFix));
    await submit({ amount: null, reason: "ظروف" });
    expect(toastText(toast.success)).toContain("10 ج.م");
    expect(toastText(toast.success)).not.toContain("40 ج.م");
  });

  it("a double submit runs once", async () => {
    vi.mocked(actions.refundCreditAction).mockResolvedValue(ok);
    tab(withFix(refundFix));
    await Promise.all([submit({ amount: 1000, reason: "x" }), submit({ amount: 1000, reason: "x" })]);
    expect(actions.refundCreditAction).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["the call throws", () => vi.mocked(actions.refundCreditAction).mockRejectedValue(new Error("offline"))],
    ["the server answers `unknown`", () => vi.mocked(actions.refundCreditAction).mockResolvedValue({ ok: false, error: { code: "unknown" } })],
  ])("%s: it may be in, so it says to check the list, never to try again, and reads it", async (_, fail) => {
    fail();
    const from = withFix(refundFix);
    tab(from);
    await submit({ amount: 1000, reason: "مسافر" });
    expect(actions.studentMoneyAction).toHaveBeenCalledExactlyOnceWith(STUDENT.id);
    const s = after(from);
    expect(s.fix).toBeNull();
    const html = tab(s);
    expect(html).toContain(p.fix.unsure);
    expect(html).not.toContain(ar.client.errors.unknown);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("refused: says why, and reads the money again as it has changed", async () => {
    vi.mocked(actions.voidPaymentAction).mockResolvedValue({ ok: false, error: { code: "refunded" } });
    const from = withFix(voidFix);
    tab(from);
    await submit({ amount: null, reason: "غلطة" });
    expect(actions.studentMoneyAction).toHaveBeenCalledTimes(1);
    const html = tab(after(from));
    expect(html).toContain(ar.client.errors.refunded);
    expect(html).not.toContain('role="dialog"');
  });

  it("a field the server refuses keeps the dialog open with the message", async () => {
    vi.mocked(actions.voidPaymentAction).mockResolvedValue({
      ok: false,
      error: { code: "invalid" },
      fieldErrors: { reason: { code: "required" } },
    });
    const from = withFix(voidFix);
    tab(from);
    await submit({ amount: null, reason: "x" });
    const s = after(from);
    expect(s).toMatchObject({ fix: voidFix, stale: false });
    expect(tab(s)).toContain(ar.client.errors.required);
    expect(actions.studentMoneyAction).not.toHaveBeenCalled();
  });

  it("when the money can't be read again: says so, hides the old figures and offers a retry", async () => {
    vi.mocked(actions.waiveChargeAction).mockResolvedValue(forgave);
    vi.mocked(actions.studentMoneyAction).mockRejectedValueOnce(new Error("offline"));
    const from = withFix(waiveFix);
    tab(from);
    await submit({ amount: null, reason: "ظروف" });
    const failed = after(from);
    const html = tab(failed);
    expect(html).toContain(p.student.balancesFailed);
    expect(html).not.toContain("100 ج.م");
    expect(disabled(html, p.fix.refund.action)).toBe(true);

    h.dispatched.length = 0;
    h.clicks.get(p.collect.balancesRetry)!();
    await flush();
    expect(after(failed)).toMatchObject({ stale: false, failed: false });
  });
});

describe("leaving the page and coming back", () => {
  it("the dialog, its message and the old figures go", () => {
    const refused = moneyReducer(withFix(voidFix), { type: "settled", problem: { fix: voidFix, error: { code: "refunded" } } });
    for (const s of [withFix(adjustFix), { ...withFix(adjustFix), error: { code: "required" as const } }, refused]) {
      expect(moneyReducer(s, { type: "left" })).toEqual({ ...initialMoneyState(money()), stale: true });
    }
  });

  it("shown again, the student's money is read again", async () => {
    const from = withFix(adjustFix);
    tab(from);
    show()();
    expect(after(from)).toMatchObject({ fix: null, stale: true });
    expect(actions.studentMoneyAction).not.toHaveBeenCalled();
    show();
    await flush();
    expect(actions.studentMoneyAction).toHaveBeenCalledExactlyOnceWith(STUDENT.id);
    expect(after(from)).toMatchObject({ fix: null, stale: false, money: { ledger: { owes: 6000 } } });
  });

  it("a read that answers after leaving is dropped", async () => {
    vi.mocked(actions.waiveChargeAction).mockResolvedValue({ ok: true, data: 4000 });
    let answer!: (r: { ok: true; data: StudentMoney }) => void;
    vi.mocked(actions.studentMoneyAction).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const from = withFix(waiveFix);
    tab(from);
    const leave = show();
    const running = submit({ amount: null, reason: "ظروف" });
    await flush();
    leave();
    answer({ ok: true, data: money() });
    await running;
    expect(after(from).stale).toBe(true);
  });

  const leaveMidFix = async (res: Awaited<ReturnType<typeof actions.refundCreditAction>>) => {
    let answer!: (r: typeof res) => void;
    vi.mocked(actions.refundCreditAction).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const from = withFix(refundFix);
    tab(from);
    const leave = show();
    const running = submit({ amount: 1000, reason: "مسافر" });
    leave();
    answer(res);
    await running;
    expect(actions.studentMoneyAction).not.toHaveBeenCalled();
    expect(after(from)).toEqual({ ...initialMoneyState(money()), stale: true });
  };

  it("a fix that finishes after leaving is told wherever the person is, naming the student", async () => {
    await leaveMidFix({ ok: true, data: undefined });
    expect(toastText(toast.success)).toBe("سلمى أحمد · رجع 10 ج.م من الرصيد");
  });

  it("an unsure or refused one too; the unsure one stays until dismissed", async () => {
    await leaveMidFix({ ok: false, error: { code: "unknown" } });
    expect(toastText(toast.error)).toContain("سلمى أحمد");
    expect(toastText(toast.error)).toContain(p.fix.leftUnsure);
    expect(vi.mocked(toast.error).mock.calls[0][1]).toMatchObject({ duration: Infinity, action: { label: p.collect.dismiss } });
    vi.mocked(toast.error).mockClear();
    h.dispatched.length = 0;
    h.layout.length = 0;
    h.effects.length = 0;
    await leaveMidFix({ ok: false, error: { code: "overCredit" } });
    expect(toastText(toast.error)).toContain(ar.client.errors.overCredit);
  });
});

describe("the page read again by the server", () => {
  it("its money replaces the one shown, but never vouches for figures waiting to be read", () => {
    const fresh = money({ owes: 4000 });
    const s = initialMoneyState(money());
    expect(moneyReducer(s, { type: "page", money: fresh })).toEqual(initialMoneyState(fresh));
    expect(moneyReducer({ ...s, stale: true }, { type: "page", money: fresh })).toMatchObject({ money: fresh, stale: true });
  });
});
