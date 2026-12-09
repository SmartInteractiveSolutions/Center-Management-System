import { describe, expect, it } from "vitest";
import { PHOTO_MAX_BYTES, precheckPhoto, sniffImageType } from "@/lib/image-type";

const bytes = (...n: number[]) => new Uint8Array(n);

describe("sniffImageType", () => {
  it("recognizes PNG, JPEG and WebP", () => {
    expect(sniffImageType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0))).toBe("image/png");
    expect(sniffImageType(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe("image/jpeg");
    expect(sniffImageType(bytes(0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50))).toBe("image/webp");
  });
  it("rejects other content", () => {
    expect(sniffImageType(new TextEncoder().encode("GIF89a"))).toBeNull();
    expect(sniffImageType(bytes(0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x41, 0x56, 0x45))).toBeNull();
    expect(sniffImageType(new Uint8Array())).toBeNull();
  });
});

describe("precheckPhoto", () => {
  it("accepts a supported type up to the limit", () => {
    expect(precheckPhoto({ size: PHOTO_MAX_BYTES, type: "image/jpeg" })).toBeNull();
    expect(precheckPhoto({ size: 1, type: "image/png" })).toBeNull();
    expect(precheckPhoto({ size: 1, type: "image/webp" })).toBeNull();
  });
  it("flags a photo over the limit, even a 4 MB phone photo", () => {
    expect(precheckPhoto({ size: PHOTO_MAX_BYTES + 1, type: "image/jpeg" })).toBe("photoSize");
    expect(precheckPhoto({ size: 4 * 1024 * 1024, type: "image/jpeg" })).toBe("photoSize");
  });
  it("flags other types", () => {
    expect(precheckPhoto({ size: 10, type: "image/gif" })).toBe("photoType");
    expect(precheckPhoto({ size: 10, type: "" })).toBe("photoType");
  });
});
