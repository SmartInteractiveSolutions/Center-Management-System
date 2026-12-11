import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement, type ComponentProps, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PDFDocument } from "pdf-lib";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getBatchPrintDataAction } from "@/app/[lang]/(admin)/admin/cards/actions";
import { BranchDetailMissingNote, PrintFileList, prepareBatchPrint } from "@/components/cards/PrintFilesButton";
import { I18nProvider } from "@/i18n/I18nProvider";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";
import { formatError } from "@/i18n/format-error";
import { idsCsv } from "@/lib/cards/layout";
import * as raster from "@/lib/cards/raster";
import type { PrintProgress } from "@/lib/cards/print-files";
import type { BatchPrintData } from "@/server/students/cards";
import { decodeBars, decodeQr, fillGroups } from "../helpers/pdf-codes";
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
  branchPhones: ["01012345678", "035500161"],
  branchAddress: "36 Abu El-Arab St, Miami",
  loginUrl: "https://saqr.example/ar/login",
  linksUrl: "https://saqr.example/ar/links",
  ...over,
});

let batch = 0;
/** A batch id no other test used, so the per-batch artwork cache starts cold. */
const newBatchId = () => `batch-${++batch}-${Math.random()}`;

const render = (el: ReactElement) =>
  renderToStaticMarkup(createElement(I18nProvider, { locale: "en", t: en.client } as ComponentProps<typeof I18nProvider>, el));

beforeEach(() => {
  vi.mocked(raster.loadCardAssets).mockResolvedValue({
    emblem: "",
    emblemMono: "",
    wordmarkOnOrange: "",
    wordmarkDark: "",
    fontCss: "",
    measure: (text, size) => text.length * size * 0.5,
  });
  vi.mocked(raster.loadIdFont).mockResolvedValue(geist);
  vi.mocked(raster.renderArtworkPng).mockReset().mockResolvedValue(tinyPng());
  action.mockReset();
});

describe("prepareBatchPrint: a batch", () => {
  it("batch files are back.pdf, front-0001-0500.pdf, front-0501-1000.pdf, ids.csv in that order for 1000 cards", async () => {
    action.mockResolvedValue({ ok: true, data: data({ firstNumber: 1001, lastNumber: 2000 }) });
    const progress: PrintProgress[] = [];
    const outcome = await prepareBatchPrint(newBatchId(), "batch", (p) => progress.push(p), realBuilder);
    if (outcome.kind !== "files") throw new Error(outcome.kind);

    const names = ["back.pdf", "front-0001-0500.pdf", "front-0501-1000.pdf", "ids.csv"];
    expect(outcome.files.map((f) => f.name)).toEqual(names);
    expect(progress).toEqual([
      { step: "back" },
      { step: "part", n: 1, total: 2 },
      { step: "part", n: 2, total: 2 },
      { step: "ids" },
    ]);
    // Real files: the back is one page for the whole branch, each front part 500 cards.
    const pages = async (i: number) =>
      (await PDFDocument.load(new Uint8Array(await outcome.files[i].blob.arrayBuffer()))).getPageCount();
    expect(await pages(0)).toBe(1);
    expect(await pages(2)).toBe(500);
    expect(await outcome.files[3].blob.text()).toBe(idsCsv("M", 1001, 2000));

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
  }, 120_000);

  it("a proof is one proof.pdf: the back and the first four fronts", async () => {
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
    // Another phone or another address is another artwork.
    action.mockResolvedValue({ ok: true, data: data({ branchPhones: ["01012345678"] }) });
    await prepareBatchPrint(id, "batch", () => {}, realBuilder);
    expect(raster.renderArtworkPng).toHaveBeenCalledTimes(4);
    action.mockResolvedValue({ ok: true, data: data({ branchAddress: "Seouf" }) });
    await prepareBatchPrint(id, "proof", () => {}, realBuilder);
    expect(raster.renderArtworkPng).toHaveBeenCalledTimes(6);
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
  it("a branch without an address refuses the download with noBranchAddress, like noBranchPhone", async () => {
    const load = vi.fn(realBuilder);
    action.mockResolvedValue({ ok: true, data: data({ branchPhone: null, branchPhones: [] }) });
    expect(await prepareBatchPrint(newBatchId(), "batch", () => {}, load)).toEqual({ kind: "noBranchPhone" });
    expect(await prepareBatchPrint(newBatchId(), "proof", () => {}, load)).toEqual({ kind: "noBranchPhone" });
    action.mockResolvedValue({ ok: true, data: data({ branchAddress: null }) });
    expect(await prepareBatchPrint(newBatchId(), "batch", () => {}, load)).toEqual({ kind: "noBranchAddress" });
    expect(await prepareBatchPrint(newBatchId(), "proof", () => {}, load)).toEqual({ kind: "noBranchAddress" });
    expect(load).not.toHaveBeenCalled();
    expect(raster.renderArtworkPng).not.toHaveBeenCalled();

    const s = en.client.cards;
    const phone = render(createElement(BranchDetailMissingNote, { missing: "phone" }));
    expect(phone).toContain(s.branchPhoneMissing.replace("'", "&#x27;"));
    const address = render(createElement(BranchDetailMissingNote, { missing: "address" }));
    expect(address).toContain(s.branchAddressMissing.replace("'", "&#x27;"));
    expect(address).not.toContain(s.branchPhoneMissing.replace("'", "&#x27;"));
    for (const html of [phone, address]) {
      expect(html).toContain('role="alert"');
      expect(html).toContain(`href="/en/admin/branches"`);
      expect(html).toContain(`>${s.branchesLink}</a>`);
    }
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

  it("a production server with no site address refuses with siteUrlNotSet, told in both languages", async () => {
    action.mockResolvedValue({ ok: false, error: { code: "siteUrlNotSet" } });
    const load = vi.fn(realBuilder);
    expect(await prepareBatchPrint(newBatchId(), "proof", () => {}, load)).toEqual({
      kind: "failed",
      error: { code: "siteUrlNotSet" },
    });
    expect(load).not.toHaveBeenCalled();
    expect(formatError(en.client.errors, "en", { code: "siteUrlNotSet" })).toBe(
      "The site address isn't set, so the cards can't be printed. Contact the developer.",
    );
    expect(formatError(ar.client.errors, "ar", { code: "siteUrlNotSet" })).toContain("كلّم المطوّر");
  });

  it("an address too long for the card refuses the download with addressTooLong, and says where to shorten it", async () => {
    // The stand-in measure gives half an em a character: 30 words of 8 can't fit two lines at 8 px.
    const address = Array.from({ length: 30 }, () => "Abcdefgh").join(" ");
    action.mockResolvedValue({ ok: true, data: data({ branchAddress: address }) });
    expect(await prepareBatchPrint(newBatchId(), "batch", () => {}, realBuilder)).toEqual({ kind: "addressTooLong" });
    expect(await prepareBatchPrint(newBatchId(), "proof", () => {}, realBuilder)).toEqual({ kind: "addressTooLong" });

    const { buildSingleCardFile, AddressTooLongError } = await realBuilder();
    const { branchName, branchPhone, branchPhones, loginUrl, linksUrl } = data();
    await expect(
      buildSingleCardFile({ code: "M-000123", branchName, branchPhone: branchPhone!, branchPhones, branchAddress: address, loginUrl, linksUrl }),
    ).rejects.toBeInstanceOf(AddressTooLongError);

    const html = render(createElement(BranchDetailMissingNote, { missing: "addressTooLong" }));
    expect(html).toContain(en.client.cards.branchAddressTooLong);
    expect(html).toContain(`href="/en/admin/branches"`);
    expect(en.client.cards.branchAddressTooLong).toContain("Settings → Branches");
  });
});

describe("buildSingleCardFile", () => {
  it("the single reprint is card-M-000123.pdf with 2 pages (front then back)", async () => {
    const { buildSingleCardFile } = await realBuilder();
    const { branchName, branchPhone, branchPhones, branchAddress, loginUrl, linksUrl } = data();
    const card = { branchName, branchPhone: branchPhone!, branchPhones, branchAddress: branchAddress!, loginUrl, linksUrl };
    for (const code of ["m-000123", "M000123", "M-00123", "ABCD-000123", "M-000123 ", "../x"]) {
      await expect(buildSingleCardFile({ code, ...card })).rejects.toThrow(RangeError);
    }
    expect(raster.renderArtworkPng).not.toHaveBeenCalled();
    const file = await buildSingleCardFile({ code: "M-000123", ...card });
    expect(file.name).toBe("card-M-000123.pdf");
    const doc = await PDFDocument.load(new Uint8Array(await file.blob.arrayBuffer()));
    expect(doc.getPageCount()).toBe(2);
    const [frontPage, backPage] = doc.getPages();
    expect(decodeBars(frontPage, fillGroups(frontPage)[0])).toBe("M-000123");
    expect(fillGroups(backPage).map((g) => decodeQr(backPage, g))).toEqual([loginUrl, linksUrl]);
  });
});
