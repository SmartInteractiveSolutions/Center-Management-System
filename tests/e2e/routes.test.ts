import { describe, expect, it } from "vitest";
import { LOCALES, dirOf } from "@/i18n/config";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";

const BASE = process.env.E2E_BASE_URL;
const DICTS = { ar, en } as const;

function get(path: string, headers: Record<string, string> = {}) {
  return fetch(`${BASE}${path}`, { redirect: "manual", headers });
}

function htmlTag(html: string): string {
  return /<html\b[^>]*>/i.exec(html)?.[0] ?? "";
}

describe.skipIf(!BASE)(
  "route languages (needs a running server at E2E_BASE_URL)",
  () => {
    for (const L of LOCALES) {
      describe(L, () => {
        it("login page is 200 with the right lang and dir, and a translated toaster label", async () => {
          const res = await get(`/${L}/login`);
          expect(res.status).toBe(200);
          const html = await res.text();
          expect(htmlTag(html)).toContain(`<html lang="${L}" dir="${dirOf(L)}"`);
          expect(html).toContain(`aria-label="${DICTS[L].client.toast.region} `);
        });

        for (const path of [`/${L}/no-such-page`, `/${L}/x/y`]) {
          it(`unknown path ${path} is a server-rendered, noindex not-found page in this locale`, async () => {
            const res = await get(path);
            const html = await res.text();
            const t = DICTS[L].notFound;
            // [...rest] renders the view itself and signals notFound() inside <Suspense>,
            // which keeps the HTML below and still sets a real 404 (verified on next start).
            expect(res.status).toBe(404);
            expect(html).toContain('<meta name="robots" content="noindex"');
            // The real root layout in the HTML itself, not Next's bare error document.
            expect(htmlTag(html)).toContain(`<html lang="${L}" dir="${dirOf(L)}"`);
            expect(htmlTag(html)).not.toContain("__next_error__");
            // The visible card, readable without JavaScript, plus a translated title.
            expect(html).toMatch(new RegExp(`<h1[^>]*>${t.title}</h1>`));
            expect(html).toContain(t.home);
            expect(html).toContain(`<title>${t.title} | ${DICTS[L].meta.siteName}</title>`);
          });
        }

        const sitePages: { path: string; title: string; alternate?: string }[] = [
          { path: `/${L}`, title: DICTS[L].meta.titles.home },
          {
            path: `/${L}/branches`,
            title: `${DICTS[L].meta.titles.siteBranches} | ${DICTS[L].meta.siteName}`,
          },
          {
            path: `/${L}/teachers`,
            title: `${DICTS[L].meta.titles.siteTeachers} | ${DICTS[L].meta.siteName}`,
          },
          {
            // Unknown filter values are ignored, never an error; the alternates stay on the bare page.
            path: `/${L}/teachers?branch=nope&subject=x`,
            title: `${DICTS[L].meta.titles.siteTeachers} | ${DICTS[L].meta.siteName}`,
            alternate: "/teachers",
          },
          {
            path: `/${L}/timetable`,
            title: `${DICTS[L].meta.titles.siteTimetable} | ${DICTS[L].meta.siteName}`,
          },
          {
            path: `/${L}/timetable?branch=miami`,
            title: `${DICTS[L].meta.titles.siteTimetable} | ${DICTS[L].meta.siteName}`,
            alternate: "/timetable",
          },
          {
            // A level that isn't one of the branch's is ignored, never an error.
            path: `/${L}/timetable?branch=miami&level=garbage`,
            title: `${DICTS[L].meta.titles.siteTimetable} | ${DICTS[L].meta.siteName}`,
            alternate: "/timetable",
          },
        ];
        for (const page of sitePages) {
          it(`website page ${page.path} is public, in this language, with hreflang alternates`, async () => {
            const res = await get(page.path);
            expect(res.status).toBe(200);
            const html = await res.text();
            expect(htmlTag(html)).toContain(`<html lang="${L}" dir="${dirOf(L)}"`);
            for (const hl of ["ar", "en"]) {
              expect(html).toMatch(
                new RegExp(
                  `<link rel="alternate" hrefLang="${hl}" href="[^"]*/${hl}${page.alternate ?? page.path.slice(3)}"`,
                  "i",
                ),
              );
            }
            expect(html).toContain(`<title>${page.title}</title>`);
            // Nothing private, anywhere in the response: no admin photo route and no
            // money amount (the fee formats are "EGP 600" and "600 ج.م").
            expect(html).not.toContain("/api/teacher-photos/");
            expect(html).not.toMatch(/EGP\s*[\d٠-٩]/);
            expect(html).not.toMatch(/[\d٠-٩]\s*ج\.م/);
            // No fee wording in the page itself. The scripts are left out only because
            // the root layout ships the whole client dictionary, whose admin form labels
            // ("Monthly fee (EGP)") would otherwise match; see the task 7 report.
            const markup = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
            expect(markup).not.toMatch(/monthly/i);
            expect(markup).not.toContain("EGP");
            expect(markup).not.toContain("ج.م");
          });
        }

        const signedOutPaths = [
          "admin",
          "student",
          "parent",
          "admin/groups",
          "admin/rooms",
          "admin/teachers",
          "admin/staff",
          "admin/branches",
          "admin/settings",
          "admin/account/password",
        ];
        for (const area of signedOutPaths) {
          it(`/${L}/${area} without a session goes to /${L}/login`, async () => {
            const res = await get(`/${L}/${area}`);
            const target = `/${L}/login`;
            if (res.status >= 300 && res.status < 400) {
              expect(res.headers.get("location")?.endsWith(target)).toBe(true);
            } else {
              // Streamed redirect (Cache Components): HTTP 200 whose payload carries the
              // framework's redirect digest, e.g. "NEXT_REDIRECT;replace;/ar/login;307;".
              expect(res.status).toBe(200);
              const html = await res.text();
              expect(html).toContain(`NEXT_REDIRECT;replace;${target};307;`);
              expect(html).toContain(
                `<meta id="__next-page-redirect" http-equiv="refresh" content="1;url=${target}"/>`,
              );
            }
            const login = await get(target);
            expect(login.status).toBe(200);
            expect(htmlTag(await login.text())).toContain(
              `<html lang="${L}" dir="${dirOf(L)}"`,
            );
          });
        }
      });
    }

    it("redirects a path with no locale using the saqr_locale cookie, keeping the query", async () => {
      const res = await get("/admin/students?q=1", {
        cookie: "saqr_locale=en",
      });
      expect(res.status).toBe(307);
      expect(
        res.headers.get("location")?.endsWith("/en/admin/students?q=1"),
      ).toBe(true);
    });

    it("redirects / to /ar with no cookie", async () => {
      const res = await get("/");
      expect(res.status).toBe(307);
      expect(new URL(res.headers.get("location") ?? "", BASE).pathname).toBe(
        "/ar",
      );
    });

    it("leaves /api/auth/ok alone", async () => {
      const res = await get("/api/auth/ok");
      expect(res.status).toBe(200);
    });
  },
);
