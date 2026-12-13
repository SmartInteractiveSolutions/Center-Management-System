import { describe, expect, it } from "vitest";
import { MAX_ATTACHMENTS, moveItem } from "@/lib/campaigns/media";
import { campaignParts } from "@/lib/campaigns/parts";

const img = { kind: "image" as const, url: "https://a.public.blob.vercel-storage.com/campaigns/1.png", mimetype: "image/png", fileName: "1.png" };
const pdf = { kind: "file" as const, url: "https://a.public.blob.vercel-storage.com/campaigns/2.pdf", mimetype: "application/pdf", fileName: "2.pdf" };
const mp4 = { kind: "video" as const, url: "https://a.public.blob.vercel-storage.com/campaigns/3.mp4", mimetype: "video/mp4", fileName: "3.mp4" };
const media = (a: typeof img | typeof pdf | typeof mp4) => ({ url: a.url, mimetype: a.mimetype, fileName: a.fileName });

describe("campaignParts", () => {
  it("is the text alone without attachments", () => {
    expect(campaignParts("Hi", [])).toEqual([{ kind: "text", text: "Hi" }]);
  });

  it("puts the text as the first attachment's caption, then the others without one, in order", () => {
    expect(campaignParts("Hi", [img, pdf, mp4])).toEqual([
      { kind: "image", media: media(img), caption: "Hi" },
      { kind: "file", media: media(pdf) },
      { kind: "video", media: media(mp4) },
    ]);
  });

  it("a first attachment that is a file carries the caption too, as a single attachment always did", () => {
    expect(campaignParts("Hi", [pdf])).toEqual([{ kind: "file", media: media(pdf), caption: "Hi" }]);
  });
});

describe("the attachment list", () => {
  it("takes up to 5", () => {
    expect(MAX_ATTACHMENTS).toBe(5);
  });

  it("moves one up or down, and stays put at either end", () => {
    expect(moveItem(["a", "b", "c"], 2, -1)).toEqual(["a", "c", "b"]);
    expect(moveItem(["a", "b", "c"], 0, 1)).toEqual(["b", "a", "c"]);
    expect(moveItem(["a", "b", "c"], 0, -1)).toEqual(["a", "b", "c"]);
    expect(moveItem(["a", "b", "c"], 2, 1)).toEqual(["a", "b", "c"]);
  });
});
