import { describe, expect, it } from "vitest";
import { NAME_TOKENS, hasNamePlaceholder, personalize } from "@/lib/campaigns/message";
import {
  cleanMimetype,
  isBlobMediaUrl,
  mediaKindFor,
  mediaProblem,
  MEDIA_RULES,
} from "@/lib/campaigns/media";

const AR = NAME_TOKENS.ar;

describe("personalize", () => {
  it("puts the name in place of {الاسم} and {name}", () => {
    expect(personalize(`أهلاً ${AR}، إزيك؟`, "منى")).toBe("أهلاً منى، إزيك؟");
    expect(personalize("Hi {name}!", "Mona")).toBe("Hi Mona!");
  });

  it("fills every placeholder, both kinds, and tolerates case and inner spaces", () => {
    expect(personalize(`${AR} and {name} and { NAME }`, "Ali")).toBe("Ali and Ali and Ali");
  });

  it("without a name drops the placeholder and the space it leaves doubled", () => {
    expect(personalize("Hi {name} there", null)).toBe("Hi there");
    expect(personalize("Hi {name}, welcome", null)).toBe("Hi, welcome");
    expect(personalize(`${AR} أهلاً`, null)).toBe("أهلاً");
    expect(personalize(`أهلاً ${AR}`, "  ")).toBe("أهلاً");
    expect(personalize("line one\n{name} line two", null)).toBe("line one\nline two");
  });

  it("a name with $ patterns is put in as written", () => {
    expect(personalize("Hi {name}", "$& $1")).toBe("Hi $& $1");
  });

  it("leaves a message without a placeholder as it is", () => {
    expect(personalize("No  placeholder here", "Ali")).toBe("No  placeholder here");
    expect(hasNamePlaceholder("No placeholder")).toBe(false);
    expect(hasNamePlaceholder(`x ${AR}`)).toBe(true);
    expect(hasNamePlaceholder("x {name}")).toBe(true);
  });
});

describe("campaign media", () => {
  it("accepts only https URLs in a public Vercel Blob store", () => {
    expect(isBlobMediaUrl("https://abc123.public.blob.vercel-storage.com/campaigns/a-x1y2.png")).toBe(true);
    for (const bad of [
      "http://abc123.public.blob.vercel-storage.com/campaigns/a.png",
      "https://abc123.private.blob.vercel-storage.com/campaigns/a.png",
      "https://public.blob.vercel-storage.com/a.png",
      "https://evil.com/abc.public.blob.vercel-storage.com/a.png",
      "https://abc.public.blob.vercel-storage.com.evil.com/a.png",
      "https://user:pw@abc.public.blob.vercel-storage.com/a.png",
      "https://abc.public.blob.vercel-storage.com:8443/a.png",
      "https://abc.public.blob.vercel-storage.com/",
      "javascript:alert(1)",
      "",
      42,
      null,
    ]) {
      expect(isBlobMediaUrl(bad), String(bad)).toBe(false);
    }
  });

  it("sends JPEG/PNG/WebP as pictures, MP4 as video, anything else as a file", () => {
    expect(mediaKindFor("image/png")).toBe("image");
    expect(mediaKindFor("IMAGE/JPEG")).toBe("image");
    expect(mediaKindFor("video/mp4")).toBe("video");
    expect(mediaKindFor("application/pdf")).toBe("file");
    expect(mediaKindFor("image/gif")).toBe("file");
    expect(mediaKindFor("")).toBe("file");
    expect(cleanMimetype("")).toBe("application/octet-stream");
    expect(cleanMimetype("text/plain; charset=x")).toBe("application/octet-stream");
  });

  it("limits pictures to 5 MB, videos to 16 MB and files to 50 MB", () => {
    const MB = 1024 * 1024;
    expect(MEDIA_RULES.image.maxBytes).toBe(5 * MB);
    expect(MEDIA_RULES.video.maxBytes).toBe(16 * MB);
    expect(MEDIA_RULES.file.maxBytes).toBe(50 * MB);
    expect(mediaProblem({ type: "image/png", size: 5 * MB })).toBeNull();
    expect(mediaProblem({ type: "image/png", size: 5 * MB + 1 })).toBe("tooBig");
    expect(mediaProblem({ type: "video/mp4", size: 16 * MB + 1 })).toBe("tooBig");
    expect(mediaProblem({ type: "application/pdf", size: 50 * MB })).toBeNull();
  });
});
