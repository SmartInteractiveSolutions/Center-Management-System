import { createElement, type ComponentProps, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ar from "@/i18n/dictionaries/ar.json";
import { I18nProvider } from "@/i18n/I18nProvider";

// The one-off charges form: what it reads from its fields, what it shows, and what a save's
// answer does. Static rendering runs no effects or events, so a stand-in of the dialog keeps the
// form's submit, and what the dialog dispatches is folded over its reducer.
const h = vi.hoisted(() => ({
  submit: null as null | ((input: unknown, opened?: unknown) => unknown),
  formSubmit: null as null | ((e: { preventDefault: () => void }) => void),
  dispatched: [] as unknown[],
  layout: [] as (() => unknown)[],
  refresh: vi.fn(),
}));

vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useLayoutEffect: (fn: () => unknown) => void h.layout.push(fn),
    useTransition: () => [false, (fn: () => void) => fn()],
    useReducer: (reducer: never, initial: never) => {
      const [s] = react.useReducer(reducer, initial) as unknown as [unknown];
      return [s, (a: unknown) => void h.dispatched.push(a)];
    },
  };
});
// The real form's submit handler, by its element.
const keepForm = vi.hoisted(
  () => (jsx: (...a: unknown[]) => unknown) =>
    (type: unknown, props: Record<string, unknown>, ...rest: unknown[]) => {
      if (type === "form") h.formSubmit = props.onSubmit as typeof h.formSubmit;
      return jsx(type, props, ...rest);
    },
);
vi.mock("react/jsx-dev-runtime", async (original) => {
  const real = await original<typeof import("react/jsx-dev-runtime")>();
  return { ...real, jsxDEV: keepForm(real.jsxDEV as never) };
});
vi.mock("react/jsx-runtime", async (original) => {
  const real = await original<typeof import("react/jsx-runtime")>();
  return { ...real, jsxs: keepForm(real.jsxs as never) };
});
vi.mock("server-only", () => ({}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: h.refresh }) }));
vi.mock("@/app/[lang]/(admin)/admin/payments/requirements/actions", () => ({
  createRequirementAction: vi.fn(),
  updateRequirementAction: vi.fn(),
}));
vi.mock("@/app/[lang]/(admin)/admin/search-actions", () => ({ searchStudentsAction: vi.fn() }));
// The popup in place, and only when open. Its content is the form: its submit handler is kept.
vi.mock("@/components/ui/dialog", async () => {
  const { createElement, isValidElement } = await import("react");
  const part = (tag: string) => ({ children }: { children?: unknown }) => createElement(tag, null, children as never);
  return {
    Dialog: ({ open, children }: { open: boolean; children?: unknown }) =>
      open ? createElement("div", { role: "dialog" }, children as never) : null,
    DialogContent: ({ children }: { children?: unknown }) => {
      const form = [children].flat().find((c) => isValidElement(c) && "onSubmit" in (c.props as object));
      h.submit = form ? (form as ReactElement<{ onSubmit: (input: unknown, opened?: unknown) => unknown }>).props.onSubmit : null;
      return createElement("div", null, children as never);
    },
    DialogHeader: part("div"),
    DialogFooter: part("div"),
    DialogTitle: part("h2"),
    DialogDescription: part("p"),
  };
});

import { toast } from "sonner";
import * as actions from "@/app/[lang]/(admin)/admin/payments/requirements/actions";
import * as form from "@/components/payments/RequirementForm";
import type { RequirementDetail } from "@/server/payments/requirements";

const { RequirementDialog, RequirementForm, closedDialog, readRequirementForm, requirementDialogReducer } = form;
type Values = form.RequirementValues;
type State = form.RequirementDialogState;

const r = ar.client.payments.requirements;
const f = r.form;
const G1 = "11111111-1111-4111-8111-111111111111";
const G2 = "22222222-2222-4222-8222-222222222222";
const L1 = "33333333-3333-4333-8333-333333333333";
const S1 = { id: "44444444-4444-4444-8444-444444444444", name: "سلمى أحمد", code: "M-000123" };

const values = (over: Partial<Values> = {}): Values => ({
  title: " كتاب المراجعة ",
  amount: "٥٠",
  optional: false,
  kind: "group",
  groupId: G1,
  levelId: "",
  students: [],
  dueDate: "2026-12-20",
  ...over,
});

const group = (id: string, active: boolean, teacher: string) => ({
  id,
  levelId: L1,
  active,
  group: {
    level: { name: "تالتة ثانوي", nameEn: null },
    subject: { name: "رياضيات", nameEn: null },
    teacher: { name: teacher, nameEn: null },
    startTime: "16:00",
    weekdays: [6],
  },
});
const options = {
  levels: [{ id: L1, name: "تالتة ثانوي", nameEn: null }],
  groups: [group(G1, true, "سمير"), group(G2, false, "هاني")],
} as unknown as ComponentProps<typeof RequirementForm>["options"];

const editing: RequirementDetail["requirement"] = {
  id: "55555555-5555-4555-8555-555555555555",
  title: "كتاب المراجعة",
  amount: 12_050,
  optional: false,
  target: "group",
  targetLabel: "مجموعة سمير",
  groupId: G2,
  levelId: null,
  dueDate: "2026-12-20",
  branchName: "ميامي",
  branchNameEn: null,
  counts: { charged: 3, paid: 1, collected: 12_050 },
};

const render = (el: ReactElement) =>
  renderToStaticMarkup(
    createElement(I18nProvider, { locale: "ar", t: ar.client } as ComponentProps<typeof I18nProvider>, el),
  )
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&");
const shownForm = (over: Partial<ComponentProps<typeof RequirementForm>> = {}) =>
  render(
    createElement(RequirementForm, {
      editing: null,
      options,
      today: "2026-12-14",
      canSearch: true,
      saving: false,
      refusal: null,
      onCancel: vi.fn(),
      onSubmit: vi.fn(),
      ...over,
    }),
  );
const textOf = (html: string) => html.replace(/<[^>]+>/g, "");
const toastText = (fn: typeof toast.error) =>
  textOf(renderToStaticMarkup(createElement("p", null, vi.mocked(fn).mock.calls[0][0] as never)));

beforeEach(() => {
  vi.clearAllMocks();
  h.submit = null;
  h.dispatched.length = 0;
  h.layout.length = 0;
});

describe("reading the form", () => {
  it("a full form is the server's input: title trimmed, Arabic digits, pounds to piasters", () => {
    expect(readRequirementForm(values(), false)).toEqual({
      errors: {},
      input: {
        title: "كتاب المراجعة",
        amount: 5000,
        optional: false,
        target: { kind: "group", groupId: G1 },
        dueDate: "2026-12-20",
      },
    });
    const level = readRequirementForm(values({ kind: "level", levelId: L1, optional: true }), false).input;
    expect(level).toMatchObject({ optional: true, target: { kind: "level", levelId: L1 } });
    const chosen = readRequirementForm(values({ kind: "students", students: [S1] }), false).input;
    expect(chosen?.target).toEqual({ kind: "students", studentIds: [S1.id] });
  });

  it("the title is required", () => {
    expect(readRequirementForm(values({ title: "   " }), false)).toEqual({
      input: null,
      errors: { title: { code: "required" } },
    });
  });

  it.each(["", "0", "-5", "abc", "60.555"])("the amount %j is refused", (amount) => {
    expect(readRequirementForm(values({ amount }), false)).toEqual({
      input: null,
      errors: { amount: { code: "invalidAmount" } },
    });
  });

  it("chosen students: at least one when creating, none needed to edit", () => {
    const none = values({ kind: "students" });
    expect(readRequirementForm(none, false)).toEqual({ input: null, errors: { target: { code: "required" } } });
    expect(readRequirementForm(none, true).input?.target).toEqual({ kind: "students", studentIds: [] });
  });

  it("a group or a level has to be picked, and so has the due date", () => {
    expect(readRequirementForm(values({ groupId: "" }), false).errors).toEqual({ target: { code: "required" } });
    // A group picked before switching to a level doesn't count.
    expect(readRequirementForm(values({ kind: "level" }), false).errors).toEqual({ target: { code: "required" } });
    expect(readRequirementForm(values({ dueDate: "" }), false).errors).toEqual({ dueDate: { code: "invalidDate" } });
  });
});

describe("the form", () => {
  it("a new one starts required, for a group, due today, and offers only running groups", () => {
    const html = shownForm();
    expect(html).toContain('value="2026-12-14"');
    expect(html).toMatch(/<option value="required" selected="">/);
    expect(html).toContain(`value="${G1}"`);
    expect(html).not.toContain(`value="${G2}"`);
    expect(html).toContain(`>${f.create}</button>`);
  });

  it("editing shows what is saved; the type and who it's for are fixed; a stopped group stays", () => {
    const html = shownForm({ editing });
    expect(html).toContain('value="120.50"');
    expect(html).toContain('value="كتاب المراجعة"');
    expect(html).toMatch(new RegExp(`<option value="${G2}" selected="">[^<]*هاني[^<]*موقوفة`));
    expect(html.match(/<select[^>]*disabled=""/g)).toHaveLength(2);
    expect(html).toContain(`>${f.save}</button>`);
  });

  it("sends what it was opened with beside what is typed; a new one sends nothing to compare", () => {
    const onSubmit = vi.fn();
    const e = { preventDefault: vi.fn() };
    shownForm({ editing, initial: values({ groupId: G2, title: "اسم تاني" }), onSubmit });
    h.formSubmit!(e);
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ title: "اسم تاني", amount: 5000 }), {
      title: editing.title,
      amount: editing.amount,
      groupId: G2,
      levelId: null,
      dueDate: editing.dueDate,
    });
    shownForm({ initial: values(), onSubmit });
    h.formSubmit!(e);
    expect(onSubmit).toHaveBeenLastCalledWith(expect.objectContaining({ amount: 5000 }), null);
  });

  describe("the due date's hint says who it charges", () => {
    const late = { ...editing, groupId: G1, dueDate: "2026-12-10" };
    const draft = (over: Partial<Values>) => values({ groupId: G1, ...over });
    const [start, end] = f.dueHintMoved.split("{date}");

    it("a group or a level: whoever joins from now up to it", () => {
      expect(shownForm()).toContain(f.dueHint);
      expect(shownForm({ initial: values({ kind: "level", levelId: L1 }) })).toContain(f.dueHint);
    });

    it("chosen students: only them, as nobody joins; optional: nothing, as nobody is charged by joining", () => {
      const chosen = shownForm({ initial: values({ kind: "students" }) });
      expect(chosen).toContain(f.dueHintStudents);
      expect(chosen).not.toContain(f.dueHint);
      const optional = shownForm({ initial: values({ optional: true }) });
      for (const hint of [f.dueHint, f.dueHintStudents]) expect(optional).not.toContain(hint);
    });

    it("a past date moved later: those who joined in between stay uncharged", () => {
      const moved = textOf(shownForm({ editing: late, initial: draft({ dueDate: "2026-12-20" }) }));
      expect(moved).toContain(start);
      expect(moved).toContain(end);
      expect(moved).not.toContain(f.dueHint);
      // Not moved; another group, charged whole; a date that hasn't passed, so nobody was left out.
      const others = [
        shownForm({ editing: late, initial: draft({ dueDate: "2026-12-10" }) }),
        shownForm({ editing: late, initial: draft({ groupId: G2, dueDate: "2026-12-20" }) }),
        shownForm({ editing: { ...late, dueDate: "2026-12-14" }, initial: draft({ dueDate: "2026-12-20" }) }),
      ];
      for (const html of others) {
        expect(html).toContain(f.dueHint);
        expect(textOf(html)).not.toContain(end);
      }
    });
  });

  it("chosen students: the picked ones can be removed; without students.view it says why not", () => {
    const initial = values({ kind: "students", students: [S1] });
    const html = shownForm({ initial });
    expect(html).toContain(S1.name);
    expect(html).toContain(`aria-label="${f.removeStudent.replace("{name}", S1.name)}"`);
    expect(shownForm({ initial, canSearch: false })).toContain(f.noSearch);
  });

  it("the server's refusal shows by its field, and nothing can be sent while saving", () => {
    const refusal = {
      ok: false,
      error: { code: "invalid" },
      fieldErrors: { target: { code: "studentsInactive", params: { names: { list: ["عمر خالد"] } } } },
    } as const;
    const html = shownForm({ initial: values({ kind: "students", students: [S1] }), refusal: refusal as never });
    expect(html).toContain("عمر خالد");
    const other = shownForm({ refusal: { ok: false, error: { code: "chooseBranch" } } });
    expect(other).toContain(ar.client.errors.chooseBranch);
    expect(shownForm({ saving: true })).toMatch(new RegExp(`<button[^>]*disabled=""[^>]*>${f.create}</button>`));
  });
});

describe("saving", () => {
  const input = readRequirementForm(values(), false).input!;
  const open: State = { ...closedDialog, open: true };
  const after = (from: State) =>
    (h.dispatched as form.RequirementDialogAction[]).reduce(requirementDialogReducer, from);
  const dialog = (over: Partial<ComponentProps<typeof RequirementDialog>> = {}, initialState = open) =>
    render(
      createElement(RequirementDialog, { options, today: "2026-12-14", canSearch: true, initialState, ...over }),
    );
  const flush = () => new Promise<void>((done) => setTimeout(done, 0));
  const send = () => {
    void h.submit!(input);
    return flush();
  };
  /** The page shown: runs its effects. Returns "leave the page". */
  const show = () => {
    const cleanups = h.layout.map((fn) => fn());
    return () => cleanups.forEach((fn) => typeof fn === "function" && fn());
  };

  it("says how many were charged and closes; a double click creates it once", async () => {
    vi.mocked(actions.createRequirementAction).mockResolvedValue({ ok: true, data: { id: "x", charged: 37 } });
    dialog();
    await Promise.all([send(), send()]);
    expect(actions.createRequirementAction).toHaveBeenCalledExactlyOnceWith(input);
    expect(toastText(toast.success)).toContain("37");
    expect(after(open)).toEqual(closedDialog);
  });

  const opened = {
    title: editing.title,
    amount: editing.amount,
    groupId: editing.groupId,
    levelId: editing.levelId,
    dueDate: editing.dueDate,
  };

  it("an edit goes to its own requirement with what its form opened with, and the page reads it again", async () => {
    vi.mocked(actions.updateRequirementAction).mockResolvedValue({ ok: true, data: undefined });
    const onSettled = vi.fn();
    dialog({ editing, onSettled });
    void h.submit!(input, opened);
    await flush();
    expect(actions.updateRequirementAction).toHaveBeenCalledWith(editing.id, input, opened);
    expect(actions.createRequirementAction).not.toHaveBeenCalled();
    expect(onSettled).toHaveBeenCalledTimes(1);
  });

  it("edited meanwhile: the form stays open and says to reload", async () => {
    const refusal = { ok: false, error: { code: "requirementChanged" } } as const;
    vi.mocked(actions.updateRequirementAction).mockResolvedValue(refusal);
    dialog({ editing, onSettled: vi.fn() });
    void h.submit!(input, opened);
    await flush();
    const s = after(open);
    expect(s).toMatchObject({ open: true, refusal });
    expect(dialog({ editing }, s)).toContain(ar.client.errors.requirementChanged);
  });

  it("a refused field keeps the form open with what was typed", async () => {
    const refusal = { ok: false, error: { code: "invalid" }, fieldErrors: { title: { code: "required" } } } as const;
    vi.mocked(actions.createRequirementAction).mockResolvedValue(refusal);
    dialog();
    await send();
    expect(after(open)).toEqual({ open: true, refusal, unsure: null });
  });

  it.each([
    ["no answer", () => vi.mocked(actions.createRequirementAction).mockRejectedValue(new Error("offline"))],
    [
      "`unknown`",
      () => vi.mocked(actions.createRequirementAction).mockResolvedValue({ ok: false, error: { code: "unknown" } }),
    ],
  ])("%s: it may be saved, so the form closes, the list is read again and it says to check", async (_, fail) => {
    fail();
    dialog();
    await send();
    const s = after(open);
    expect(s).toEqual({ open: false, refusal: null, unsure: input.title });
    expect(h.refresh).toHaveBeenCalledTimes(1);
    const text = textOf(dialog({}, s));
    expect(text).toContain(f.unsure.replace("{title}", input.title));
    expect(text).not.toContain(ar.client.errors.unknown);
  });

  it("left while saving: the form is closed and the answer is told by a toast, naming it", async () => {
    let answer!: (r: { ok: false; error: { code: "unknown" } }) => void;
    vi.mocked(actions.createRequirementAction).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    dialog();
    const leave = show();
    void h.submit!(input);
    leave();
    answer({ ok: false, error: { code: "unknown" } });
    await flush();
    expect(after(open)).toEqual(closedDialog);
    expect(toastText(toast.error)).toContain(input.title);
    expect(vi.mocked(toast.error).mock.calls[0][1]).toMatchObject({ duration: Infinity });
  });
});
