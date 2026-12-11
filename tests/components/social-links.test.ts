import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SocialLinksSection } from "@/components/settings/SocialLinksManager";
import { branchPhones, LinksHeader, LinksView, type LinkItem, type LinksBranch } from "@/components/site/LinksView";
import { SocialIcon } from "@/components/site/SocialIcon";
import { I18nProvider } from "@/i18n/I18nProvider";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";
import type { SocialLink } from "@/server/site/social-links";

// The manager imports server actions (database, session); a render test needs none of them.
vi.mock("server-only", () => ({}));
vi.mock("@/app/[lang]/(admin)/admin/settings/actions", () => ({
  createSocialLinkAction: vi.fn(),
  updateSocialLinkAction: vi.fn(),
  deleteSocialLinkAction: vi.fn(),
  moveSocialLinkAction: vi.fn(),
}));

const links: SocialLink[] = [
  { id: "l1", label: "قناة ثانوي", url: "https://wa.me/201000000000", kind: "whatsapp", sortOrder: 0 },
  { id: "l2", label: "Facebook page", url: "https://facebook.com/saqr", kind: "facebook", sortOrder: 1 },
];

const renderSection = (role: ComponentProps<typeof SocialLinksSection>["role"]) =>
  renderToStaticMarkup(
    createElement(
      I18nProvider,
      { locale: "en", t: en.client } as ComponentProps<typeof I18nProvider>,
      createElement(SocialLinksSection, { role, links }),
    ),
  );

describe("social links settings section", () => {
  it("staff never see the social links section; owner sees each link's label", () => {
    expect(renderSection("staff")).toBe("");
    for (const role of ["owner", "manager", "developer"] as const) {
      const html = renderSection(role);
      expect(html).toContain(en.client.settings.socialLinks.title);
      expect(html).toContain("قناة ثانوي");
      expect(html).toContain("Facebook page");
      expect(html).toContain('<bdi dir="ltr">https://wa.me/201000000000</bdi>');
    }
  });

  it("the first link cannot move up and the last cannot move down", () => {
    const html = renderSection("owner");
    const up = [...html.matchAll(/<button[^>]*aria-label="Move up:[^>]*>/g)].map((m) => m[0]);
    const down = [...html.matchAll(/<button[^>]*aria-label="Move down:[^>]*>/g)].map((m) => m[0]);
    expect(up[0]).toContain('disabled=""');
    expect(up[1]).not.toContain('disabled=""');
    expect(down[0]).not.toContain('disabled=""');
    expect(down[1]).toContain('disabled=""');
  });
});

const items: LinkItem[] = links;
const branches: LinksBranch[] = [
  {
    id: "b1",
    name: "فرع المعادي",
    nameEn: "Maadi branch",
    address: "شارع ٩",
    addressEn: "9 Street",
    phones: "01000000001 - 01100000002",
  },
  { id: "b2", name: "فرع نصر", nameEn: null, address: null, addressEn: null, phones: null },
];

const view = (locale: "ar" | "en", l: LinkItem[] = items, b: LinksBranch[] = branches) =>
  renderToStaticMarkup(
    createElement(LinksView, { links: l, branches: b, locale, t: (locale === "ar" ? ar : en).site.links }),
  );

describe("links page", () => {
  it("the links page shows one button per link with its url and the branch phones", () => {
    const html = view("en");
    const anchors = [...html.matchAll(/<a [^>]*>/g)].map((m) => m[0]);
    for (const l of links) {
      const a = anchors.find((x) => x.includes(`href="${l.url}"`));
      expect(a, l.url).toBeDefined();
      expect(a).toContain('target="_blank"');
      expect(a).toContain('rel="noopener noreferrer"');
      expect(html).toContain(`<bdi>${l.label}</bdi>`);
    }
    expect(html).toContain('data-kind="whatsapp"');
    expect(html).toContain('data-kind="facebook"');
    expect(anchors).toContain(anchors.find((x) => x.includes('href="tel:01000000001"')));
    expect(html).toContain('href="tel:01100000002"');
    expect(html).toContain('<bdi dir="ltr">01000000001</bdi>');
    expect(html).toContain("<bdi>Maadi branch</bdi>");
    expect(html).toContain("<bdi>9 Street</bdi>");
  });

  it("shows the empty message, in both languages, when there are no links", () => {
    expect(view("ar", [], [])).toContain("لسه مفيش روابط");
    expect(view("en", [], [])).toContain(en.site.links.empty);
    expect(view("ar", [], [])).not.toContain("<a ");
  });

  it("splits phones and builds tel targets, Arabic digits and a plus included", () => {
    expect(branchPhones(null)).toEqual([]);
    expect(branchPhones("٠١٠٠٠٠٠٠٠٠١ ، +20 10 0000 0002 / 123 ; 03/5500161")).toEqual([
      { text: "٠١٠٠٠٠٠٠٠٠١", href: "tel:01000000001" },
      { text: "+20 10 0000 0002", href: "tel:+201000000002" },
      { text: "03/5500161", href: "tel:035500161" },
    ]);
  });

  it("the header shows the centre's name as the page heading", () => {
    const html = renderToStaticMarkup(createElement(LinksHeader, { siteName: en.meta.siteName, lead: "x" }));
    expect(html).toContain(`<h1`);
    expect(html).toContain(en.meta.siteName);
  });
});

describe("SocialIcon", () => {
  it("draws an aria-hidden svg for every kind", () => {
    for (const kind of ["whatsapp", "tiktok", "facebook", "instagram", "youtube", "website"] as const) {
      const html = renderToStaticMarkup(createElement(SocialIcon, { kind }));
      expect(html).toContain("<svg");
      expect(html).toContain('aria-hidden="true"');
      expect(html).toContain(`data-kind="${kind}"`);
    }
  });
});

describe("dictionaries", () => {
  it("have the same social-links keys in both languages", () => {
    expect(Object.keys(ar.client.settings.socialLinks.kinds)).toEqual(Object.keys(en.client.settings.socialLinks.kinds));
    expect(Object.keys(ar.site.links)).toEqual(Object.keys(en.site.links));
  });
});
