import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement, type ComponentProps, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PDFDocument } from "pdf-lib";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getBatchPrintDataAction } from "@/app/[lang]/(admin)/admin/cards/actions";
import { PhoneMissingNote, PrintFileList, prepareBatchPrint } from "@/components/cards/PrintFilesButton";
import { I18nProvider } from "@/i18n/I18nProvider";
import en from "@/i18n/dictionaries/en.json";
import { idsCsv } from "@/lib/cards/layout";
import * as raster from "@/lib/cards/raster";
import type { PrintProgress } from "@/lib/cards/print-files";
import type { BatchPrintData } from "@/server/students/cards";
import { tinyPng } from "../helpers/png";

// The button imports a server action (database, session); these tests need none of it.
vi.mock("server-only", () => ({}));
vi.mock("@/app/[lang]/(admin)/admin/cards/actions", () => ({
  createCardBatchAction: vi.fn(),
  getBatchPrintDataAction: vi.fn(),
  lookupCardAction: vi.fn(),
}));
// The browser-only half of the builder (canvas, fetch): stand-ins, so the real PDFs get built in node.
vi.mock("@/lib/cards/raster", () => ({
  loadCardAssets: vi.fn(),
  loadIdFont: vi.fn(),
  renderArtworkPng: vi.fn(),
}));

const action = vi.mocked(getBatchPrintDataAction);
const geist = new Uint8Array(readFileSync(join(process.cwd(), "public/fonts/Geist-Regular.ttf")));
const realBuilder = () => import("@/lib/cards/print-files");

const data = (over: Partial<BatchPrintData> = {}): BatchPrintData => ({
  prefix: "M",
  firstNumber: 1001,
  lastNumber: 1003,
  branchName: "Miami",
  branchNameEn: "Miami",
  branchPhone: "01012345678",
  ...over,
});

let batch = 0;
/** A batch id no other test used, so the per-batch artwork cache starts cold. */
const newBatchId = () => `batch-${++batch}-${Math.random()}`;

const render = (el: ReactElement) =>
  renderToStaticMarkup(createElement(I18nProvider, { locale: "en", t: en.client } as ComponentProps<typeof I18nProvider>, el));

beforeEach(() => {
  vi.mocked(raster.loadCardAssets).mockResolvedValue({ emblem: "", wordmarkDark: "", wordmarkLight: "", fontCss: "" });
  vi.mocked(raster.loadIdFont).mockResolvedValue(geist);
  vi.mocked(raster.renderArtworkPng).mockReset().mockResolvedValue(tinyPng());
  action.mockReset();
});

describe("prepareBatchPrint: a batch", () => {
  it("builds front.pdf, every back part and ids.csv, in that order, and the list shows them so", async () => {
    action.mockResolvedValue({ ok: true, data: data({ firstNumber: 1001, lastNumber: 2001 }) });
    const progress: PrintProgress[] = [];
    const outcome = await prepareBatchPrint(newBatchId(), "batch", (p) => progress.push(p), realBuilder);
    if (outcome.kind !== "files") throw new Error(outcome.kind);

    const names = ["front.pdf", "back-0001-0500.pdf", "back-0501-1000.pdf", "back-1001-1001.pdf", "ids.csv"];
    expect(outcome.files.map((f) => f.name)).toEqual(names);
    expect(progress).toEqual([
      { step: "front" },
      { step: "part", n: 1, total: 3 },
      { step: "part", n: 2, total: 3 },
      { step: "part", n: 3, total: 3 },
      { step: "ids" },
    ]);
    // Real files: the last part is one page, and the list of IDs is the whole batch.
    const last = await PDFDocument.load(new Uint8Array(await outcome.files[3].blob.arrayBuffer()));
    expect(last.getPageCount()).toBe(1);
    expect(await outcome.files[4].blob.text()).toBe(idsCsv("M", 1001, 2001));

    const html = render(
      createElement(PrintFileList, {
        files: outcome.files.map((f, i) => ({ name: f.name, url: `blob:test/${i}` })),
        label: "Print files",
        onClose: () => {},
      }),
    );
    expect([...html.matchAll(/download="([^"]+)"/g)].map((m) => m[1])).toEqual(names);
    expect([...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1])).toEqual(names.map((_, i) => `blob:test/${i}`));
    expect(html).toContain(`>${en.client.cards.closeFiles}</button>`);
  }, 60_000);

  it("a proof is one proof.pdf: the front and the first four backs", async () => {
    action.mockResolvedValue({ ok: true, data: data({ firstNumber: 1, lastNumber: 5000 }) });
    const outcome = await prepareBatchPrint(newBatchId(), "proof", () => {}, realBuilder);
    if (outcome.kind !== "files") throw new Error(outcome.kind);
    expect(outcome.files.map((f) => f.name)).toEqual(["proof.pdf"]);
    const doc = await PDFDocument.load(new Uint8Array(await outcome.files[0].blob.arrayBuffer()));
    expect(doc.getPageCount()).toBe(5);
  });

  it("the proof and the batch files share one render of the artwork", async () => {
    const id = newBatchId();
    action.mockResolvedValue({ ok: true, data: data() });
    await prepareBatchPrint(id, "proof", () => {}, realBuilder);
    expect(raster.renderArtworkPng).toHaveBeenCalledTimes(2); // front and back
    await prepareBatchPrint(id, "batch", () => {}, realBuilder);
    expect(raster.renderArtworkPng).toHaveBeenCalledTimes(2);
    // Another branch phone is another artwork.
    action.mockResolvedValue({ ok: true, data: data({ branchPhone: "01198765432" }) });
    await prepareBatchPrint(id, "batch", () => {}, realBuilder);
    expect(raster.renderArtworkPng).toHaveBeenCalledTimes(4);
  });

  it("a failed render isn't kept: the next try renders again", async () => {
    const id = newBatchId();
    action.mockResolvedValue({ ok: true, data: data() });
    vi.mocked(raster.renderArtworkPng).mockRejectedValueOnce(new Error("the artwork did not settle"));
    await expect(prepareBatchPrint(id, "proof", () => {}, realBuilder)).rejects.toThrow("did not settle");
    const outcome = await prepareBatchPrint(id, "proof", () => {}, realBuilder);
    expect(outcome.kind).toBe("files");
  });
});

describe("prepareBatchPrint: nothing to build", () => {
  it("a branch without a phone shows the note and never loads the builder", async () => {
    action.mockResolvedValue({ ok: true, data: data({ branchPhone: null }) });
    const load = vi.fn(realBuilder);
    expect(await prepareBatchPrint(newBatchId(), "batch", () => {}, load)).toEqual({ kind: "phoneMissing" });
    expect(await prepareBatchPrint(newBatchId(), "proof", () => {}, load)).toEqual({ kind: "phoneMissing" });
    expect(load).not.toHaveBeenCalled();
    expect(raster.renderArtworkPng).not.toHaveBeenCalled();

    const html = render(createElement(PhoneMissingNote));
    expect(html).toContain(en.client.cards.branchPhoneMissing.replace("'", "&#x27;"));
    expect(html).toContain(`href="/en/admin/branches"`);
    expect(html).toContain(`>${en.client.cards.branchPhoneLink}</a>`);
  });

  it("a refused request is passed on, without loading the builder", async () => {
    action.mockResolvedValue({ ok: false, error: { code: "notFound" } });
    const load = vi.fn(realBuilder);
    expect(await prepareBatchPrint(newBatchId(), "batch", () => {}, load)).toEqual({
      kind: "failed",
      error: { code: "notFound" },
    });
    expect(load).not.toHaveBeenCalled();
  });
});

describe("buildSingleCardFile", () => {
  it("builds card-<ID>.pdf for a real ID and refuses anything else before rendering", async () => {
    const { buildSingleCardFile } = await realBuilder();
    const card = { branchName: "Miami", branchPhone: "01012345678" };
    for (const code of ["m-000123", "M000123", "M-00123", "ABCD-000123", "M-000123 ", "../x"]) {
      await expect(buildSingleCardFile({ code, ...card })).rejects.toThrow(RangeError);
    }
    expect(raster.renderArtworkPng).not.toHaveBeenCalled();
    const file = await buildSingleCardFile({ code: "M-000123", ...card });
    expect(file.name).toBe("card-M-000123.pdf");
    const doc = await PDFDocument.load(new Uint8Array(await file.blob.arrayBuffer()));
    expect(doc.getPageCount()).toBe(2);
  });
});
