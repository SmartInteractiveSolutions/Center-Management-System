import ar from "@/i18n/dictionaries/ar.json";
import type { BatchPrintData } from "@/server/students/cards";
import { backStaticSvg, frontSvg, type CardArtworkText } from "./artwork";
import { buildBackPdf, buildCardPdf, buildFrontPdf } from "./build-pdf";
import { codesInRange, idsCsv, partRanges, rasterSizePx } from "./layout";
import { loadCardAssets, renderArtworkPng } from "./raster";

/**
 * Browser only: builds the print-shop files and saves them, one download at a time. Loaded
 * on demand by the print buttons, so pdf-lib and the rest stay out of the page's bundle.
 */

/**
 * The card's lines always come from the Arabic dictionary, even when the admin is in
 * English: the printed cards are Arabic.
 */
const CARD_TEXT: CardArtworkText = ar.cardArtwork;

/** How many backs go in the proof, after the front. */
export const PROOF_BACKS = 4;

export type PrintProgress = { step: "front" } | { step: "part"; n: number; total: number } | { step: "ids" };

const PDF = "application/pdf";
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Saves bytes or text as a download. */
function save(data: Uint8Array | string, fileName: string, type: string): void {
  const blob = new Blob([typeof data === "string" ? data : new Uint8Array(data)], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.append(a);
  a.click();
  a.remove();
  // Revoked later: the download may still be reading it.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Both sides' static artwork as 600 dpi PNGs, for this branch. */
async function artwork(branchName: string, phone: string): Promise<{ front: Uint8Array; back: Uint8Array }> {
  const assets = await loadCardAssets();
  const { width } = rasterSizePx();
  const front = await renderArtworkPng(frontSvg({ branchName, text: CARD_TEXT, assets }), width);
  const back = await renderArtworkPng(backStaticSvg({ branchName, phone, text: CARD_TEXT, assets }), width);
  return { front, back };
}

/** `front.pdf`, each `back-….pdf` part, then `ids.csv`. */
export async function downloadBatchFiles(
  data: BatchPrintData & { branchPhone: string },
  onProgress: (p: PrintProgress) => void,
): Promise<void> {
  onProgress({ step: "front" });
  const art = await artwork(data.branchName, data.branchPhone);
  save(await buildFrontPdf({ staticFrontPng: art.front }), "front.pdf", PDF);

  const parts = partRanges(data.firstNumber, data.lastNumber);
  for (const [i, part] of parts.entries()) {
    onProgress({ step: "part", n: i + 1, total: parts.length });
    // Lets the progress paint before the next part blocks the page.
    await pause(50);
    const codes = codesInRange(data.prefix, part.from, part.to);
    save(await buildBackPdf({ codes, staticBackPng: art.back }), part.fileName, PDF);
  }

  onProgress({ step: "ids" });
  await pause(50);
  save(idsCsv(data.prefix, data.firstNumber, data.lastNumber), "ids.csv", "text/csv");
}

/** `proof.pdf`: the front and the batch's first four backs, with the cut and safe-zone guides. */
export async function downloadProof(data: BatchPrintData & { branchPhone: string }): Promise<void> {
  const art = await artwork(data.branchName, data.branchPhone);
  const last = Math.min(data.lastNumber, data.firstNumber + PROOF_BACKS - 1);
  const codes = codesInRange(data.prefix, data.firstNumber, last);
  save(await buildCardPdf({ staticFrontPng: art.front, staticBackPng: art.back, codes, proof: true }), "proof.pdf", PDF);
}

/** `card-M-000123.pdf`: one card's front and back, for a reprint. */
export async function downloadSingleCard(b: { code: string; branchName: string; branchPhone: string }): Promise<void> {
  const art = await artwork(b.branchName, b.branchPhone);
  const pdf = await buildCardPdf({ staticFrontPng: art.front, staticBackPng: art.back, codes: [b.code] });
  save(pdf, `card-${b.code}.pdf`, PDF);
}
