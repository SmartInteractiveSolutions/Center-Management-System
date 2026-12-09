"use client"; // Error boundaries must be Client Components.

import { usePathname } from "next/navigation";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";
import { DEFAULT_LOCALE, dirOf, isLocale } from "@/i18n/config";
import "./globals.css";

const FATAL = { ar: ar.client.fatal, en: en.client.fatal };

const CSS = `
.fatal{background:#fff6ea;color:#1b0f08}
.fatal h1{color:#4a2312}
.fatal button{background:#4a2312;color:#fff6ea}
@media (prefers-color-scheme: dark){
.fatal{background:#1b0f08;color:#fff6ea}
.fatal h1{color:#fcc77a}
.fatal button{background:#f7941d;color:#1b0f08}
}`;

/**
 * Last-resort error UI: replaces the root layout when it fails, so it has no providers.
 * It reads the language from the URL and renders its own document. Inline styles keep it
 * readable in both color schemes even if the stylesheet fails.
 */
export default function GlobalError({ retry }: { error: unknown; retry: () => void }) {
  const first = usePathname()?.split("/")[1] ?? "";
  const locale = isLocale(first) ? first : DEFAULT_LOCALE;
  const t = FATAL[locale];
  return (
    <html lang={locale} dir={dirOf(locale)}>
      <body
        className="fatal"
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontFamily: "system-ui, 'Segoe UI', Tahoma, sans-serif",
        }}
      >
        <style>{CSS}</style>
        <title>{`${t.title} | ${t.siteName}`}</title>
        <main role="alert" style={{ textAlign: "center", padding: "2rem" }}>
          <h1 style={{ fontSize: "1.5rem", fontWeight: 900 }}>{t.title}</h1>
          <p>{t.body}</p>
          <button
            type="button"
            onClick={() => retry()}
            style={{
              marginTop: "1rem",
              padding: "0.6rem 1.5rem",
              fontSize: "1rem",
              fontWeight: 700,
              border: "none",
              borderRadius: "0.5rem",
              cursor: "pointer",
            }}
          >
            {t.retry}
          </button>
        </main>
      </body>
    </html>
  );
}
