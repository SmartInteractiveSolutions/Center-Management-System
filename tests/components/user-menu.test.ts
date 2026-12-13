import { createElement, Fragment, type ComponentProps, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UserMenu } from "@/components/shell/UserMenu";
import { I18nProvider } from "@/i18n/I18nProvider";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";
import { inDesktopApp } from "@/lib/desktop-app";

const desktop = vi.hoisted(() => ({ inApp: false }));

// The sign-out action reaches the database and the session; these tests need none of it.
vi.mock("server-only", () => ({}));
vi.mock("@/app/actions/session", () => ({ logout: vi.fn() }));
vi.mock("@/components/shell/useInDesktopApp", () => ({ useInDesktopApp: () => desktop.inApp }));
// Radix renders the open menu in a portal, which static rendering skips: lay the items out inline.
vi.mock("@/components/ui/dropdown-menu", () => {
  const pass = ({ children }: { children?: ReactNode }) => createElement(Fragment, null, children);
  const tag = (t: string) => {
    const Tag = ({ children }: { children?: ReactNode }) => createElement(t, null, children);
    return Tag;
  };
  return {
    DropdownMenu: pass,
    DropdownMenuTrigger: tag("button"),
    DropdownMenuContent: tag("div"),
    DropdownMenuLabel: tag("div"),
    DropdownMenuSeparator: () => createElement("hr"),
    DropdownMenuItem: ({ asChild, children }: { asChild?: boolean; children?: ReactNode }) =>
      asChild ? children : createElement("div", { role: "menuitem" }, children),
  };
});

const BLOB = "https://abc123xyz.public.blob.vercel-storage.com";
const app = { url: `${BLOB}/SaqrCenter-Setup-1.2.3-AbC123.exe`, version: "1.2.3" };

function render(locale: "ar" | "en", el: ReactElement) {
  const t = (locale === "ar" ? ar : en).client;
  return renderToStaticMarkup(
    createElement(I18nProvider, { locale, t } as ComponentProps<typeof I18nProvider>, el),
  );
}

const menu = (desktopApp: ComponentProps<typeof UserMenu>["desktopApp"]) =>
  createElement(UserMenu, { name: "Amr", login: "amr@example.com", desktopApp });

beforeEach(() => {
  desktop.inApp = false;
});

describe("UserMenu: the desktop app download", () => {
  it("links to the installer with download, the label, the Windows note and the version in a bdi", () => {
    const html = render("en", menu(app));
    expect(html).toContain(`href="${app.url}"`);
    expect(html).toMatch(new RegExp(`<a href="${app.url.replace(/[.]/g, "\\.")}" download="">`));
    expect(html).not.toContain('target="_blank" rel="noopener noreferrer" download');
    expect(html).toContain(en.client.account.desktopApp);
    expect(html).toContain(en.client.account.desktopAppNote);
    expect(html).toMatch(/<bdi dir="ltr"[^>]*>1\.2\.3<\/bdi>/);
  });

  it("is in Arabic on the Arabic menu", () => {
    const html = render("ar", menu(app));
    expect(ar.client.account.desktopApp).toBe("نزّل تطبيق الكمبيوتر");
    expect(ar.client.account.desktopAppNote).toBe("للويندوز");
    expect(html).toContain(ar.client.account.desktopApp);
    expect(html).toContain(ar.client.account.desktopAppNote);
  });

  it("shows the note without a version when the file name had none", () => {
    const html = render("en", menu({ url: `${BLOB}/saqr.exe`, version: null }));
    expect(html).toContain(`href="${BLOB}/saqr.exe"`);
    expect(html).toContain(en.client.account.desktopAppNote);
    // The only bdi left is the login's.
    expect(html.match(/<bdi/g)).toHaveLength(1);
    expect(html).toContain(">amr@example.com</bdi>");
  });

  it("isn't there without a URL", () => {
    const html = render("en", menu(null));
    expect(html).not.toContain("download");
    expect(html).not.toContain(en.client.account.desktopApp);
    expect(html).not.toContain(en.client.account.desktopAppNote);
    // The rest of the menu is untouched.
    expect(html).toContain(en.client.account.changePassword);
    expect(html).toContain(en.client.account.signOut);
  });

  it("isn't there inside the desktop app", () => {
    desktop.inApp = true;
    const html = render("en", menu(app));
    expect(html).not.toContain(app.url);
    expect(html).not.toContain(en.client.account.desktopApp);
    expect(html).toContain(en.client.account.changePassword);
  });
});

describe("inDesktopApp", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("is false on the server (no window)", () => {
    expect(typeof window).toBe("undefined");
    expect(inDesktopApp()).toBe(false);
  });

  it("is false in a browser without window.saqrDesktop", () => {
    vi.stubGlobal("window", {});
    expect(inDesktopApp()).toBe(false);
  });

  it("is true when the desktop app exposed window.saqrDesktop", () => {
    vi.stubGlobal("window", { saqrDesktop: { version: "1.2.3", print: () => {} } });
    expect(inDesktopApp()).toBe(true);
  });

  it("the hook answers no when rendered from server HTML, whatever the window says (no hydration mismatch)", async () => {
    const { useInDesktopApp } =
      await vi.importActual<typeof import("@/components/shell/useInDesktopApp")>("@/components/shell/useInDesktopApp");
    vi.stubGlobal("window", { saqrDesktop: { version: "1.2.3", print: () => {} } });
    const Probe = () => createElement("i", null, String(useInDesktopApp()));
    expect(renderToStaticMarkup(createElement(Probe))).toBe("<i>false</i>");
  });
});
