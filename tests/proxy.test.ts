import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { config, proxy } from "@/proxy";

describe("locale proxy", () => {
  it("redirects a path with no locale to the cookie's locale, keeping the query", () => {
    const req = new NextRequest("http://localhost/admin/students?q=1", {
      headers: { cookie: "saqr_locale=en" },
    });
    const res = proxy(req);
    expect(res).toBeDefined();
    expect(res!.status).toBe(307);
    expect(res!.headers.get("location")).toMatch(/\/en\/admin\/students\?q=1$/);
  });

  it("falls back to Arabic without a valid cookie", () => {
    const res = proxy(
      new NextRequest("http://localhost/", { headers: { cookie: "saqr_locale=fr" } }),
    );
    expect(res!.headers.get("location")).toMatch(/^http:\/\/localhost\/ar$/);
  });

  it("stays on the same origin", () => {
    const res = proxy(new NextRequest("http://localhost//evil.com/x"));
    const location = new URL(res!.headers.get("location")!);
    expect(location.origin).toBe("http://localhost");
  });

  it("lets localized paths through", () => {
    expect(proxy(new NextRequest("http://localhost/ar/login"))).toBeUndefined();
    expect(proxy(new NextRequest("http://localhost/en"))).toBeUndefined();
    // The card's QR code opens these: public, no sign-in.
    expect(proxy(new NextRequest("http://localhost/ar/links"))).toBeUndefined();
    expect(proxy(new NextRequest("http://localhost/en/links"))).toBeUndefined();
  });

  describe("matcher", () => {
    const matches = (url: string) => unstable_doesMiddlewareMatch({ config, url });

    it("runs on every page path, dotted or look-alike ones included", () => {
      expect(config.matcher).toBeDefined();
      for (const url of ["/", "/admin/students", "/ar/login", "/foo.bar", "/apiary", "/_nextish"])
        expect(matches(url), url).toBe(true);
    });

    it("skips /api, /_next and the favicon", () => {
      for (const url of [
        "/api",
        "/api/auth/ok",
        "/_next/static/x.js",
        "/_next/image",
        "/.well-known/workflow/v1/flow",
        "/favicon.ico",
        "/brand/saqr-emblem.svg",
      ])
        expect(matches(url), url).toBe(false);
    });

    it("skips the robots and sitemap files", () => {
      for (const url of ["/robots.txt", "/sitemap.xml"]) expect(matches(url), url).toBe(false);
    });

    it("skips every metadata file directly in src/app (add new ones to the matcher)", () => {
      const served: Record<string, (ext: string) => string> = {
        robots: () => "/robots.txt",
        sitemap: () => "/sitemap.xml",
        manifest: () => "/manifest.webmanifest",
        icon: (ext) => `/icon.${ext}`,
        "apple-icon": (ext) => `/apple-icon.${ext}`,
        "opengraph-image": (ext) => `/opengraph-image.${ext}`,
        "twitter-image": (ext) => `/twitter-image.${ext}`,
      };
      const entries = readdirSync(join(process.cwd(), "src", "app"), { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const dot = entry.name.lastIndexOf(".");
        const stem = entry.name.slice(0, dot);
        const ext = entry.name.slice(dot + 1);
        const url = served[stem]?.(["ts", "js", "tsx", "jsx"].includes(ext) ? "png" : ext);
        if (url === undefined) continue;
        expect(matches(url), `${entry.name} -> ${url}`).toBe(false);
      }
    });

    it("skips every top-level entry of public/ (add new ones to the matcher)", () => {
      const entries = readdirSync(join(process.cwd(), "public"), { withFileTypes: true });
      expect(entries.length).toBeGreaterThan(0);
      for (const entry of entries) {
        const url = entry.isDirectory() ? `/${entry.name}/x` : `/${entry.name}`;
        expect(matches(url), url).toBe(false);
      }
    });
  });
});
