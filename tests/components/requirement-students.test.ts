import { createElement, type ComponentProps, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";
import { I18nProvider } from "@/i18n/I18nProvider";

// One requirement's page. Static rendering runs no effects and no events: the tick boxes keep
// their handler by the student's name, the delete dialog its confirm, and what the page
// dispatches is folded over its reducer, as in the other payments screens' tests.
const h = vi.hoisted(() => ({
  ticks: new Map<string, (on: boolean) => unknown>(),
  confirm: null as null | (() => unknown),
  settled: null as null | (() => unknown),
  dispatched: [] as unknown[],
  layout: [] as (() => unknown)[],
  effects: [] as (() => unknown)[],
  push: vi.fn(),
}));

vi.mock("react/jsx-dev-runtime", async (original) => {
  const real = await original<typeof import("react/jsx-dev-runtime")>();
  return { ...real, jsxDEV: keepTicks(real.jsxDEV as never) };
});
vi.mock("react/jsx-runtime", async (original) => {
  const real = await original<typeof import("react/jsx-runtime")>();
  return { ...real, jsx: keepTicks(real.jsx as never) };
});
const keepTicks = vi.hoisted(
  () => (jsx: (...a: unknown[]) => unknown) =>
    (type: unknown, props: Record<string, unknown>, ...rest: unknown[]) => {
      if (type === "input" && props.type === "checkbox") {
        const onChange = props.onChange as (e: unknown) => unknown;
        h.ticks.set(props["aria-label"] as string, (on) => onChange({ target: { checked: on } }));
      }
      return jsx(type, props, ...rest);
    },
);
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
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: h.push, refresh: vi.fn() }) }));
vi.mock("@/app/[lang]/(admin)/admin/payments/requirements/actions", () => ({
  deleteRequirementAction: vi.fn(),
  optInAction: vi.fn(),
  optOutAction: vi.fn(),
  requirementAction: vi.fn(),
}));
vi.mock("@/components/payments/RequirementForm", async () => {
  const { createElement } = await import("react");
  return {
    RequirementDialog: (p: { disabled?: boolean; onSettled: () => unknown }) => {
      h.settled = p.onSettled;
      return createElement("button", { "data-edit": "", disabled: p.disabled });
    },
  };
});
vi.mock("@/components/forms/ConfirmDialog", async () => {
  const { createElement } = await import("react");
  return {
    ConfirmDialog: (p: { body: unknown; onConfirm: () => unknown; children: unknown }) => {
      h.confirm = p.onConfirm;
      return createElement("div", null, p.children as never, createElement("p", null, p.body as never));
    },
  };
});

import { toast } from "sonner";
import * as actions from "@/app/[lang]/(admin)/admin/payments/requirements/actions";
import {
  RequirementStudents,
  initialRequirementState,
  requirementReducer,
  type RequirementPageAction,
  type RequirementPageState,
} from "@/components/payments/RequirementStudents";
import type { RequirementDetail } from "@/server/payments/requirements";

const r = ar.client.payments.requirements;
const ID = "55555555-5555-4555-8555-555555555555";
const kid = (
  n: number,
  name: string,
  state: RequirementDetail["students"][number]["state"],
  paid = 0,
): RequirementDetail["students"][number] => ({
  studentId: `${n}`.repeat(8) + "-1111-4111-8111-111111111111",
  name,
  code: `M-00000${n}`,
  state,
  amount: 5000,
  paid,
});
const PAID = kid(1, "أحمد علي", "paid", 5000);
const PART = kid(2, "بسمة سعد", "partial", 2000);
const OPEN = kid(3, "تامر حسن", "open");
const WAIVED = kid(4, "جنى عادل", "waived");
const FREE = kid(5, "حسن فؤاد", "notTicked");

const detail = (students = [PAID, PART, OPEN, WAIVED, FREE], optional = true): RequirementDetail => ({
  requirement: {
    id: ID,
    title: "رحلة المتحف",
    amount: 5000,
    optional,
    target: "group",
    targetLabel: "مجموعة سمير",
    groupId: "g",
    levelId: null,
    dueDate: "2026-12-20",
    branchName: "ميامي",
    branchNameEn: null,
    counts: { charged: 4, paid: 1, collected: 7000 },
  },
  students,
});

const render = (el: ReactElement) =>
  renderToStaticMarkup(
    createElement(I18nProvider, { locale: "ar", t: ar.client } as ComponentProps<typeof I18nProvider>, el),
  )
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&");
const page = (
  s: RequirementPageState = initialRequirementState(detail()),
  props: Partial<ComponentProps<typeof RequirementStudents>> = {},
) =>
  render(
    createElement(RequirementStudents, {
      detail: s.detail,
      options: { levels: [], groups: [] },
      today: "2026-12-14",
      canSeeStudents: true,
      showBranch: false,
      chooseBranch: false,
      initialState: s,
      ...props,
    }),
  );
const after = (from: RequirementPageState) =>
  (h.dispatched as RequirementPageAction[]).reduce(requirementReducer, from);
const textOf = (html: string) => html.replace(/<[^>]+>/g, "");
const toastText = (fn: typeof toast.error) =>
  textOf(renderToStaticMarkup(createElement("p", null, vi.mocked(fn).mock.calls[0][0] as never)));
const label = (k: { name: string }) => r.students.tick.replace("{name}", k.name);
const flush = () => new Promise<void>((done) => setTimeout(done, 0));
const tick = (k: { name: string }, on: boolean) => {
  void h.ticks.get(label(k))!(on);
  return flush();
};
const confirmDelete = () => {
  void h.confirm!();
  return flush();
};
const box = (html: string, k: { name: string }) => new RegExp(`<input[^>]*aria-label="${label(k)}"[^>]*>`).exec(html)![0];
const show = () => {
  const cleanups = [...h.layout, ...h.effects].map((fn) => fn());
  return () => cleanups.forEach((fn) => typeof fn === "function" && fn());
};

beforeEach(() => {
  vi.clearAllMocks();
  h.ticks.clear();
  h.confirm = null;
  h.settled = null;
  h.dispatched.length = 0;
  h.layout.length = 0;
  h.effects.length = 0;
  vi.mocked(actions.requirementAction).mockResolvedValue({ ok: true, data: detail([PAID]) });
});

describe("what the page shows", () => {
  it("who it's for, every state with its count, and what was collected", () => {
    const html = page();
    for (const s of Object.values(r.students.state)) expect(html, s).toContain(s);
    expect(html).toMatch(new RegExp(`>${r.students.collected}</dt><dd[^>]*><bdi>70 ج\\.م</bdi></dd>`));
    expect(html).toContain("مجموعة سمير");
    expect(html).toContain(`href="/ar/admin/students/${PAID.studentId}"`);
    expect(page(undefined, { canSeeStudents: false })).not.toContain("/admin/students/");
  });

  it("only who has paid nothing and wasn't forgiven can be ticked or unticked", () => {
    const html = page();
    for (const k of [PAID, PART, WAIVED]) expect(box(html, k), k.name).toContain("disabled");
    for (const k of [OPEN, FREE]) expect(box(html, k), k.name).not.toContain("disabled");
    expect(box(html, OPEN)).toContain("checked");
    expect(box(html, FREE)).not.toContain("checked");
  });

  it("no ticks on a required one, nor anything to change without payments.edit or a branch", () => {
    expect(page(initialRequirementState(detail([PAID, OPEN], false)))).not.toContain('type="checkbox"');
    const readOnly = page(undefined, { options: null, chooseBranch: true });
    expect(readOnly).not.toContain('type="checkbox"');
    expect(readOnly).not.toContain("data-edit");
    expect(readOnly).not.toContain(r.remove.action);
    expect(readOnly).toContain(r.chooseBranch);
  });

  it("old figures are hidden and nothing can be changed until it is read again", async () => {
    const from = { ...initialRequirementState(detail()), stale: true };
    const html = page(from);
    expect(html).not.toContain("ج.م");
    expect(box(html, OPEN)).toContain("disabled");
    expect(html).toMatch(/<button data-edit="" disabled="">/);
    await tick(OPEN, false);
    await confirmDelete();
    expect(actions.optOutAction).not.toHaveBeenCalled();
    expect(actions.deleteRequirementAction).not.toHaveBeenCalled();
  });
});

describe("ticking", () => {
  it("charges the student once however often it is clicked, then reads the page again", async () => {
    vi.mocked(actions.optInAction).mockResolvedValue({ ok: true, data: undefined });
    const from = initialRequirementState(detail());
    page(from);
    await Promise.all([tick(FREE, true), tick(FREE, true)]);
    expect(actions.optInAction).toHaveBeenCalledExactlyOnceWith(ID, FREE.studentId);
    expect(toastText(toast.success)).toContain(FREE.name);
    expect(after(from)).toEqual(initialRequirementState(detail([PAID])));
  });

  it("unticking goes to its own action; a refusal names the student and the page is read again", async () => {
    vi.mocked(actions.optOutAction).mockResolvedValue({ ok: false, error: { code: "hasPayments" } });
    const from = initialRequirementState(detail());
    page(from);
    await tick(OPEN, false);
    expect(actions.optOutAction).toHaveBeenCalledWith(ID, OPEN.studentId);
    const s = after(from);
    expect(s).toMatchObject({ stale: false, detail: detail([PAID]) });
    const text = textOf(page(s));
    expect(text).toContain(`${OPEN.name}: ${ar.client.errors.hasPayments}`);
  });

  it("no answer: it may be saved, so it says to check, never to try again", async () => {
    vi.mocked(actions.optInAction).mockRejectedValue(new Error("offline"));
    vi.mocked(actions.requirementAction).mockRejectedValue(new Error("offline"));
    const from = initialRequirementState(detail());
    page(from);
    await tick(FREE, true);
    const s = after(from);
    expect(s).toMatchObject({ stale: true, failed: true });
    const html = page(s);
    expect(textOf(html)).toContain(r.students.unsure);
    // The read failed here, so neither text may say the list was read again.
    for (const said of [r.students.unsure, r.remove.unsure]) expect(said).not.toContain("اتقرت");
    const english = en.client.payments.requirements;
    for (const said of [english.students.unsure, english.remove.unsure]) expect(said).not.toContain("read again");
    expect(html).not.toContain(ar.client.errors.unknown);
    expect(html).toContain(r.students.failed);
    expect(html).not.toContain("ج.م");
  });

  it("left meanwhile: a toast names the student, and nothing is read for a hidden page", async () => {
    let answer!: (res: { ok: false; error: { code: "unknown" } }) => void;
    vi.mocked(actions.optInAction).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const from = initialRequirementState(detail());
    page(from);
    const leave = show();
    void tick(FREE, true);
    leave();
    answer({ ok: false, error: { code: "unknown" } });
    await flush();
    expect(toastText(toast.error)).toContain(FREE.name);
    expect(toastText(toast.error)).toContain("رحلة المتحف");
    expect(actions.requirementAction).not.toHaveBeenCalled();
    expect(after(from)).toEqual({ ...from, stale: true });
  });

  it("coming back reads it again", async () => {
    const from = initialRequirementState(detail());
    page(from);
    show()();
    expect(actions.requirementAction).not.toHaveBeenCalled();
    show();
    await flush();
    expect(actions.requirementAction).toHaveBeenCalledExactlyOnceWith(ID);
    expect(after(from)).toEqual(initialRequirementState(detail([PAID])));
  });
});

describe("deleting and editing", () => {
  it("says how many lose the charge, then goes back to the list, with nothing left to press", async () => {
    vi.mocked(actions.deleteRequirementAction).mockResolvedValue({ ok: true, data: undefined });
    const from = initialRequirementState(detail());
    expect(textOf(page(from))).toContain(r.remove.body.replace("{title}", "رحلة المتحف").replace("{count}", "4"));
    await confirmDelete();
    expect(actions.deleteRequirementAction).toHaveBeenCalledExactlyOnceWith(ID);
    expect(h.push).toHaveBeenCalledWith("/ar/admin/payments/requirements");
    expect(actions.requirementAction).not.toHaveBeenCalled();
    expect(after(from).stale).toBe(true);
  });

  it("refused with money on it: says so and stays", async () => {
    vi.mocked(actions.deleteRequirementAction).mockResolvedValue({ ok: false, error: { code: "hasPayments" } });
    const from = initialRequirementState(detail());
    page(from);
    await confirmDelete();
    expect(h.push).not.toHaveBeenCalled();
    expect(textOf(page(after(from)))).toContain(ar.client.errors.hasPayments);
  });

  it("no answer and it's gone: the page says it isn't there, with the way back", async () => {
    vi.mocked(actions.deleteRequirementAction).mockRejectedValue(new Error("offline"));
    vi.mocked(actions.requirementAction).mockResolvedValue({ ok: false, error: { code: "notFound" } });
    const from = initialRequirementState(detail());
    page(from);
    await confirmDelete();
    const html = page(after(from));
    expect(html).toContain(r.students.gone);
    expect(html).toContain('href="/ar/admin/payments/requirements"');
    expect(html).not.toContain(OPEN.name);
  });

  it("after an edit the page is read again", async () => {
    const from = initialRequirementState(detail());
    page(from);
    h.settled!();
    await flush();
    expect(after(from)).toEqual(initialRequirementState(detail([PAID])));
  });
});
