import { describe, expect, it } from "vitest";
import { isMapUrl } from "@/lib/map-url";

describe("isMapUrl", () => {
  it("accepts https Google Maps links", () => {
    expect(isMapUrl("https://maps.app.goo.gl/abc")).toBe(true);
    expect(isMapUrl("https://www.google.com/maps/place/x")).toBe(true);
    expect(isMapUrl("https://google.com/maps?q=x")).toBe(true);
    expect(isMapUrl("https://maps.google.com/?q=x")).toBe(true);
    expect(isMapUrl("https://goo.gl/maps/abc")).toBe(true);
  });
  it("rejects everything else", () => {
    expect(isMapUrl("http://maps.app.goo.gl/abc")).toBe(false);
    expect(isMapUrl("https://evil.com/maps")).toBe(false);
    expect(isMapUrl("javascript:alert(1)")).toBe(false);
    expect(isMapUrl("https://www.google.com/search")).toBe(false);
    expect(isMapUrl("https://google.com.evil.com/maps")).toBe(false);
    expect(isMapUrl("https://maps.google.com@evil.com/")).toBe(false);
    expect(isMapUrl("")).toBe(false);
  });
});
