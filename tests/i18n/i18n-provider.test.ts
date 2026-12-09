import { createElement, type ComponentProps, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import en from "@/i18n/dictionaries/en.json";
import { I18nProvider, PublicI18nProvider, useI18n, usePublicI18n } from "@/i18n/I18nProvider";
import { publicClientDictionary } from "@/i18n/public-client";

function PublicProbe() {
  const { locale, t } = usePublicI18n();
  return `${locale}:${t.theme.toDark}`;
}

function AdminProbe() {
  const { t } = useI18n();
  return t.groups.title;
}

// The providers' props type requires children, which arrive as the third argument.
const publicTree = (children: ReactNode) =>
  createElement(
    PublicI18nProvider,
    { locale: "en", t: publicClientDictionary(en.client) } as ComponentProps<
      typeof PublicI18nProvider
    >,
    children,
  );

const adminTree = (children: ReactNode) =>
  createElement(
    I18nProvider,
    { locale: "en", t: en.client } as ComponentProps<typeof I18nProvider>,
    children,
  );

describe("the i18n providers", () => {
  it("usePublicI18n reads the public subset", () => {
    expect(renderToStaticMarkup(publicTree(createElement(PublicProbe)))).toBe(
      `en:${en.client.theme.toDark}`,
    );
  });

  it("usePublicI18n also works under the admin's full provider", () => {
    const html = renderToStaticMarkup(adminTree(createElement(PublicProbe)));
    expect(html).toBe(`en:${en.client.theme.toDark}`);
  });

  it("useI18n refuses the public subset instead of returning missing admin strings", () => {
    expect(() => renderToStaticMarkup(publicTree(createElement(AdminProbe)))).toThrow(
      /usePublicI18n/,
    );
  });

  it("a nested admin provider gives useI18n the full dictionary", () => {
    const html = renderToStaticMarkup(publicTree(adminTree(createElement(AdminProbe))));
    expect(html).toBe(en.client.groups.title);
  });

  it("both hooks throw outside any provider", () => {
    expect(() => renderToStaticMarkup(createElement(PublicProbe))).toThrow();
    expect(() => renderToStaticMarkup(createElement(AdminProbe))).toThrow();
  });
});
