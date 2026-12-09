import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Toaster } from "@/components/ui/sonner";
import { PublicI18nProvider } from "@/i18n/I18nProvider";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";
import { publicClientDictionary } from "@/i18n/public-client";

describe("Toaster", () => {
  for (const [locale, dict] of [
    ["ar", ar],
    ["en", en],
  ] as const) {
    it(`labels its notifications region from the ${locale} dictionary's public strings`, () => {
      const html = renderToStaticMarkup(
        createElement(
          PublicI18nProvider,
          // children arrive as the third argument below.
          { locale, t: publicClientDictionary(dict.client) } as ComponentProps<
            typeof PublicI18nProvider
          >,
          createElement(Toaster),
        ),
      );
      expect(html).toContain(`aria-label="${dict.client.toast.region} `);
    });
  }
});
