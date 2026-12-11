import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createSearchController,
  DEBOUNCE_MS,
  type Found,
  type SearchAnswer,
} from "@/components/shell/student-search-controller";
import type { ActionResult } from "@/lib/action-result";

type Deferred = { q: string; resolve: (r: ActionResult<SearchAnswer>) => void };

function setup() {
  const calls: Deferred[] = [];
  const found: Found[] = [];
  const search = vi.fn(
    (q: string) =>
      new Promise<ActionResult<SearchAnswer>>((resolve) => {
        calls.push({ q, resolve });
      }),
  );
  const controller = createSearchController({ search, onFound: (f) => found.push(f) });
  controller.activate();
  return { calls, found, search, controller };
}

const hit = (id: string): ActionResult<SearchAnswer> => ({
  ok: true,
  data: { exact: { studentId: id, retired: false }, results: [] },
});
const miss: ActionResult<SearchAnswer> = { ok: true, data: { exact: null, results: [] } };

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("student search controller", () => {
  it("opens on the first Enter even when the answer arrives after the debounce would have fired", async () => {
    const { calls, search, controller, found } = setup();
    controller.type("M-000123");
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS - 150); // the scanner presses Enter within milliseconds
    const pending = controller.resolve("M-000123");
    expect(search).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS * 3); // a slow round trip: the old timer must be gone
    expect(search).toHaveBeenCalledTimes(1);
    calls[0].resolve(hit("s1"));
    await expect(pending).resolves.toEqual({ studentId: "s1", retired: false });
    expect(found).toHaveLength(1);
  });

  it("still honours the Enter's answer when the debounced request was already in flight", async () => {
    const { calls, controller } = setup();
    controller.type("M-000123");
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS); // the debounced request A is out
    const pending = controller.resolve("M-000123"); // Enter: request B
    expect(calls.map((c) => c.q)).toEqual(["M-000123", "M-000123"]);
    calls[0].resolve(miss); // A answers first, with nothing
    calls[1].resolve(hit("s2"));
    await expect(pending).resolves.toEqual({ studentId: "s2", retired: false });
  });

  it("settles the list when Enter finds no exact match, so 'Searching' never sticks", async () => {
    const { calls, found, controller } = setup();
    controller.type("M-000999");
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    const pending = controller.resolve("M-000999");
    calls[1].resolve(miss);
    await expect(pending).resolves.toBeNull();
    expect(found.at(-1)).toMatchObject({ q: "M-000999", exact: null, failed: false });
    // The answered query is not searched again when the box settles on it.
    controller.type("M-000999");
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS * 2);
    expect(calls).toHaveLength(2);
  });

  it("drops an answer after the dialog closed or the box changed", async () => {
    const closed = setup();
    const p1 = closed.controller.resolve("M-000123");
    closed.controller.dispose();
    closed.calls[0].resolve(hit("s1"));
    await expect(p1).resolves.toBeNull();
    expect(closed.found).toHaveLength(0);

    const changed = setup();
    const p2 = changed.controller.resolve("M-000123");
    changed.controller.type("M-0001234");
    changed.calls[0].resolve(hit("s1"));
    await expect(p2).resolves.toBeNull();
    expect(changed.found).toHaveLength(0);
  });

  it("marks a failed look-up and lets the same query be tried again", async () => {
    const { calls, found, controller } = setup();
    controller.type("abc");
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    calls[0].resolve({ ok: false, error: { code: "unknown" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(found.at(-1)).toMatchObject({ q: "abc", failed: true });
    controller.type("abc");
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    expect(calls).toHaveLength(2);
  });

  it("lookupCode: a student ID with no student in the branch is notFound, so the panel says so instead of staying silent", async () => {
    const { calls, controller, found } = setup();
    const pending = controller.lookupCode("M-000999");
    expect(calls.map((c) => c.q)).toEqual(["M-000999"]);
    calls[0].resolve(miss);
    await expect(pending).resolves.toEqual({ kind: "notFound", q: "M-000999" });
    expect(found.at(-1)).toMatchObject({ q: "M-000999", exact: null, failed: false });
  });

  it("lookupCode: text that isn't a student ID is invalid at once, without asking the server", async () => {
    const { search, controller } = setup();
    await expect(controller.lookupCode("M-12")).resolves.toEqual({ kind: "invalid", q: "M-12" });
    await expect(controller.lookupCode("M-000000")).resolves.toEqual({ kind: "invalid", q: "M-000000" });
    expect(search).not.toHaveBeenCalled();
  });

  it("lookupCode: a match opens with the code as an ID (an Arabic-layout scan included)", async () => {
    const { calls, controller } = setup();
    const scan = `${String.fromCharCode(0x0629)}-000123`; // what the M key types on an Arabic layout
    const pending = controller.lookupCode(scan);
    calls[0].resolve(hit("s1"));
    await expect(pending).resolves.toEqual({
      kind: "open",
      exact: { studentId: "s1", retired: false },
      code: "M-000123",
    });
  });

  it("lookupCode: no message after a failed look-up (the list says it failed), a changed box or a closed dialog", async () => {
    const failed = setup();
    const p1 = failed.controller.lookupCode("M-000123");
    failed.calls[0].resolve({ ok: false, error: { code: "unknown" } });
    await expect(p1).resolves.toBeNull();
    expect(failed.found.at(-1)).toMatchObject({ failed: true });

    const changed = setup();
    const p2 = changed.controller.lookupCode("M-000123");
    changed.controller.type("M-0001");
    changed.calls[0].resolve(miss);
    await expect(p2).resolves.toBeNull();

    const closed = setup();
    const p3 = closed.controller.lookupCode("M-000123");
    closed.controller.dispose();
    closed.calls[0].resolve(miss);
    await expect(p3).resolves.toBeNull();
  });
});
