import ar from "@/i18n/dictionaries/ar.json";
import type { BatchPrintData } from "@/server/students/cards";
import { backStaticSvg, frontStaticSvg, type CardArtworkText } from "./artwork";

/** Thrown by any build when the branch's address can't fit the card. */
export { AddressTooLongError } from "./artwork";
import { buildBackPdf, buildCardPdf, buildFrontPdf, buildProofPdf } from "./build-pdf";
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

/** How many fronts go in the proof, after the back. */
export const PROOF_FRONTS = 4;

/** A student ID as printed: `M-000123` (the database's own check). */
const CODE = /^[A-Z]{1,3}-\d{6}$/;

export type PrintProgress = { step: "back" } | { step: "part"; n: number; total: number } | { step: "ids" };

/** A built file, named as the print shop expects. */
export type PrintFile = { name: string; blob: Blob };

/**
 * What the branch puts on its cards: the name, its phones (the first on the back's lost-card
 * line), its address, and the URLs the back's QRs open. The button checks a phone and an
 * address exist before anything is built.
 */
export type BranchCard = {
  branchName: string;
  branchPhone: string;
  branchPhones: string[];
  branchAddress: string;
  loginUrl: string;
  linksUrl: string;
};
type Artwork = { front: Uint8Array; back: Uint8Array; idFont: Uint8Array };

const PDF = "application/pdf";
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const pdfFile = (name: string, bytes: Uint8Array): PrintFile => ({ name, blob: new Blob([new Uint8Array(bytes)], { type: PDF }) });

/**
 * Both sides' static artwork (600 dpi PNGs) and the ID font, rendered once per key for the
 * page's lifetime: a batch's proof and its print files share one render, so what the proof
 * showed is what the batch prints. A failed render is forgotten, so a retry renders again.
 * The QRs are drawn by the PDF, so their URLs aren't part of the key.
 */
const artworkCache = new Map<string, Promise<Artwork>>();

function artwork(key: string, card: BranchCard): Promise<Artwork> {
  const cacheKey = [key, card.branchName, card.branchPhone, card.branchPhones.join(","), card.branchAddress].join("\u0000");
  let entry = artworkCache.get(cacheKey);
  if (!entry) {
    entry = (async () => {
      const [assets, idFont] = await Promise.all([loadCardAssets(), loadIdFont()]);
      const { width } = rasterSizePx();
      const front = await renderArtworkPng(
        frontStaticSvg({
          branchName: card.branchName,
          phones: card.branchPhones,
          address: card.branchAddress,
          text: CARD_TEXT,
          assets,
        }),
        width,
      );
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

type BatchData = Omit<BatchPrintData, keyof BranchCard> & BranchCard;

const backInput = (art: Artwork, card: BranchCard) => ({
  staticBackPng: art.back,
  loginUrl: card.loginUrl,
  linksUrl: card.linksUrl,
});

/** `back.pdf` (the branch's one back), each `front-….pdf` part, then `ids.csv`, in that order. */
export async function buildBatchFiles(
  batchId: string,
  data: BatchData,
  onProgress: (p: PrintProgress) => void,
): Promise<PrintFile[]> {
  onProgress({ step: "back" });
  const art = await artwork(`batch:${batchId}`, data);
  const files = [pdfFile("back.pdf", await buildBackPdf(backInput(art, data)))];

  const parts = partRanges(data.firstNumber, data.lastNumber);
  for (const [i, part] of parts.entries()) {
    onProgress({ step: "part", n: i + 1, total: parts.length });
    // Lets the progress paint before the next part blocks the page.
    await pause(20);
    const codes = codesInRange(data.prefix, part.from, part.to);
    files.push(pdfFile(part.fileName, await buildFrontPdf({ codes, staticFrontPng: art.front, idFont: art.idFont })));
  }

  onProgress({ step: "ids" });
  const csv = idsCsv(data.prefix, data.firstNumber, data.lastNumber);
  files.push({ name: "ids.csv", blob: new Blob([csv], { type: "text/csv" }) });
  return files;
}

/** `proof.pdf`: the back and the batch's first four fronts, with the cut and safe-zone guides. */
export async function buildProofFile(batchId: string, data: BatchData): Promise<PrintFile> {
  const art = await artwork(`batch:${batchId}`, data);
  const last = Math.min(data.lastNumber, data.firstNumber + PROOF_FRONTS - 1);
  const codes = codesInRange(data.prefix, data.firstNumber, last);
  const pdf = await buildProofPdf({ ...backInput(art, data), staticFrontPng: art.front, idFont: art.idFont, codes });
  return pdfFile("proof.pdf", pdf);
}

/** `card-M-000123.pdf`: one card's front, then the back, for a reprint. */
export async function buildSingleCardFile(b: { code: string } & BranchCard): Promise<PrintFile> {
  if (!CODE.test(b.code)) throw new RangeError("not a student ID");
  const art = await artwork("card", b);
  const pdf = await buildCardPdf({ ...backInput(art, b), staticFrontPng: art.front, idFont: art.idFont, codes: [b.code] });
  return pdfFile(`card-${b.code}.pdf`, pdf);
}
