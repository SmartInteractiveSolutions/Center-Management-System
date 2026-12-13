import { describe, expect, it } from "vitest";
import { parseDesktopAppUrl } from "@/lib/desktop-app";

const BLOB = "https://abc123xyz.public.blob.vercel-storage.com";

describe("parseDesktopAppUrl", () => {
  it("accepts the Blob URL of the installer and reads the version from the file name", () => {
    expect(parseDesktopAppUrl(`${BLOB}/SaqrCenter-Setup-1.0.0.exe`)).toEqual({
      url: `${BLOB}/SaqrCenter-Setup-1.0.0.exe`,
      version: "1.0.0",
    });
  });

  it("reads the version when Blob appended a random suffix", () => {
    expect(parseDesktopAppUrl(`${BLOB}/desktop/SaqrCenter-Setup-1.2.10-AbC123.exe`)).toEqual({
      url: `${BLOB}/desktop/SaqrCenter-Setup-1.2.10-AbC123.exe`,
      version: "1.2.10",
    });
  });

  it("keeps a valid installer URL whose name carries no version, without one", () => {
    expect(parseDesktopAppUrl(`${BLOB}/saqr-latest.exe`)).toEqual({ url: `${BLOB}/saqr-latest.exe`, version: null });
  });

  it("trims surrounding whitespace", () => {
    expect(parseDesktopAppUrl(`  ${BLOB}/SaqrCenter-Setup-1.0.0.exe\n`)?.url).toBe(`${BLOB}/SaqrCenter-Setup-1.0.0.exe`);
  });

  it.each([
    ["empty", ""],
    ["blank", "   "],
    ["missing", undefined],
    ["http", "http://abc123xyz.public.blob.vercel-storage.com/SaqrCenter-Setup-1.0.0.exe"],
    ["another host", "https://example.com/SaqrCenter-Setup-1.0.0.exe"],
    ["a host that only contains the Blob suffix", "https://public.blob.vercel-storage.com.evil.com/SaqrCenter-Setup-1.0.0.exe"],
    ["the bare Blob suffix as a host", "https://public.blob.vercel-storage.com/SaqrCenter-Setup-1.0.0.exe"],
    ["a non-.exe path", `${BLOB}/SaqrCenter-Setup-1.0.0.zip`],
    [".exe only in the query", `${BLOB}/SaqrCenter-Setup-1.0.0.zip?f=.exe`],
    ["credentials in the URL", "https://user:pass@abc123xyz.public.blob.vercel-storage.com/SaqrCenter-Setup-1.0.0.exe"],
    ["not a URL", "SaqrCenter-Setup-1.0.0.exe"],
    ["javascript", "javascript:alert(1)//.public.blob.vercel-storage.com/x.exe"],
  ])("refuses %s", (_, raw) => {
    expect(parseDesktopAppUrl(raw)).toBeNull();
  });
});
