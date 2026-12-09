import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Toaster } from "@/components/ui/sonner";
import { I18nProvider } from "@/i18n/I18nProvider";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";

describe("Toaster", () => {
  for (const [locale, dict] of [
    ["ar", ar],
    ["en", en],
  ] as const) {
    it(`labels its notifications region from the ${locale} dictionary`, () => {
      const html = renderToStaticMarkup(
        createElement(
          I18nProvider,
          // children arrive as the third argument below.
          { locale, t: dict.client } as ComponentProps<typeof I18nProvider>,
          createElement(Toaster),
        ),
      );
      expect(html).toContain(`aria-label="${dict.client.toast.region} `);
    });
  }
});
