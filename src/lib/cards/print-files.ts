import ar from "@/i18n/dictionaries/ar.json";
import type { BatchPrintData } from "@/server/students/cards";
import { backStaticSvg, frontSvg, type CardArtworkText } from "./artwork";
import { buildBackPdf, buildCardPdf, buildFrontPdf } from "./build-pdf";
import { codesInRange, idsCsv, partRanges, rasterSizePx } from "./layout";
import { loadCardAssets, loadIdFont, renderArtworkPng } from "./raster";

/**
 * Browser only: builds the print-shop files as Blobs. Loaded on demand by the print
 * buttons, so pdf-lib and the rest stay out of the page's bundle. The buttons save them: a
 * batch's files as a list to click one by one, a proof or a reprint straight away.
 */

/**
 * The card's lines always come from the Arabic dictionary, even when the admin is in
 * English: the printed cards are Arabic.
 */
const CARD_TEXT: CardArtworkText = ar.cardArtwork;

/** How many backs go in the proof, after the front. */
export const PROOF_BACKS = 4;

/** A student ID as printed: `M-000123` (the database's own check). */
const CODE = /^[A-Z]{1,3}-\d{6}$/;

export type PrintProgress = { step: "front" } | { step: "part"; n: number; total: number } | { step: "ids" };

/** A built file, named as the print shop expects. */
export type PrintFile = { name: string; blob: Blob };

type BranchCard = { branchName: string; branchPhone: string };
type Artwork = { front: Uint8Array; back: Uint8Array; idFont: Uint8Array };

const PDF = "application/pdf";
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const pdfFile = (name: string, bytes: Uint8Array): PrintFile => ({ name, blob: new Blob([new Uint8Array(bytes)], { type: PDF }) });

/**
 * Both sides' static artwork (600 dpi PNGs) and the ID font, rendered once per key for the
 * page's lifetime: a batch's proof and its print files share one render, so what the proof
 * showed is what the batch prints. A failed render is forgotten, so a retry renders again.
 */
const artworkCache = new Map<string, Promise<Artwork>>();

function artwork(key: string, card: BranchCard): Promise<Artwork> {
  const cacheKey = [key, card.branchName, card.branchPhone].join("\u0000");
  let entry = artworkCache.get(cacheKey);
  if (!entry) {
    entry = (async () => {
      const [assets, idFont] = await Promise.all([loadCardAssets(), loadIdFont()]);
      const { width } = rasterSizePx();
      const front = await renderArtworkPng(frontSvg({ branchName: card.branchName, text: CARD_TEXT, assets }), width);
      const back = await renderArtworkPng(
        backStaticSvg({ branchName: card.branchName, phone: card.branchPhone, text: CARD_TEXT, assets }),
        width,
      );
      return { front, back, idFont };
    })();
    artworkCache.set(cacheKey, entry);
    entry.catch(() => artworkCache.delete(cacheKey));
  }
  return entry;
}

type BatchData = BatchPrintData & BranchCard;

/** `front.pdf`, each `back-….pdf` part, then `ids.csv`, in that order. */
export async function buildBatchFiles(
  batchId: string,
  data: BatchData,
  onProgress: (p: PrintProgress) => void,
): Promise<PrintFile[]> {
  onProgress({ step: "front" });
  const art = await artwork(`batch:${batchId}`, data);
  const files = [pdfFile("front.pdf", await buildFrontPdf({ staticFrontPng: art.front }))];

  const parts = partRanges(data.firstNumber, data.lastNumber);
  for (const [i, part] of parts.entries()) {
    onProgress({ step: "part", n: i + 1, total: parts.length });
    // Lets the progress paint before the next part blocks the page.
    await pause(20);
    const codes = codesInRange(data.prefix, part.from, part.to);
    files.push(pdfFile(part.fileName, await buildBackPdf({ codes, staticBackPng: art.back, idFont: art.idFont })));
  }

  onProgress({ step: "ids" });
  const csv = idsCsv(data.prefix, data.firstNumber, data.lastNumber);
  files.push({ name: "ids.csv", blob: new Blob([csv], { type: "text/csv" }) });
  return files;
}

/** `proof.pdf`: the front and the batch's first four backs, with the cut and safe-zone guides. */
export async function buildProofFile(batchId: string, data: BatchData): Promise<PrintFile> {
  const art = await artwork(`batch:${batchId}`, data);
  const last = Math.min(data.lastNumber, data.firstNumber + PROOF_BACKS - 1);
  const codes = codesInRange(data.prefix, data.firstNumber, last);
  const pdf = await buildCardPdf({
    staticFrontPng: art.front,
    staticBackPng: art.back,
    idFont: art.idFont,
    codes,
    proof: true,
  });
  return pdfFile("proof.pdf", pdf);
}

/** `card-M-000123.pdf`: one card's front and back, for a reprint. */
export async function buildSingleCardFile(b: { code: string } & BranchCard): Promise<PrintFile> {
  if (!CODE.test(b.code)) throw new RangeError("not a student ID");
  const art = await artwork("card", b);
  const pdf = await buildCardPdf({
    staticFrontPng: art.front,
    staticBackPng: art.back,
    idFont: art.idFont,
    codes: [b.code],
  });
  return pdfFile(`card-${b.code}.pdf`, pdf);
}
