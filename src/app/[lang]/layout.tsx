import type { Metadata } from "next";
import { Cairo } from "next/font/google";
import { notFound } from "next/navigation";
import { ThemeProvider } from "@/components/theme/ThemeProvider";
import { Toaster } from "@/components/ui/sonner";
import { PublicI18nProvider } from "@/i18n/I18nProvider";
import { LOCALES, dirOf, isLocale } from "@/i18n/config";
import { getDictionary } from "@/i18n/get-dictionary";
import { publicClientDictionary } from "@/i18n/public-client";
import { siteUrl } from "@/lib/site-url";
import "../globals.css";

const cairo = Cairo({
  variable: "--font-cairo",
  subsets: ["arabic", "latin"],
  weight: ["400", "600", "700", "900"],
});

/** Both languages are prerendered; any other first segment is not a page. */
export function generateStaticParams() {
  return LOCALES.map((lang) => ({ lang }));
}

export async function generateMetadata({
  params,
}: Pick<LayoutProps<"/[lang]">, "params">): Promise<Metadata> {
  const { lang } = await params;
  if (!isLocale(lang)) notFound();
  const dict = await getDictionary(lang);
  return {
    metadataBase: siteUrl(),
    title: { default: dict.meta.titles.default, template: `%s | ${dict.meta.siteName}` },
  };
}

/**
 * The root layout: one document per language, with its `lang` and `dir`. The theme
 * (light, dark or the system's) is remembered per device under `saqr-theme`.
 *
 * Its provider carries only the public client strings (`PUBLIC_CLIENT_SECTIONS`), since
 * it is serialized into every page; the admin layout nests the full dictionary.
 */
export default async function RootLayout({ children, params }: LayoutProps<"/[lang]">) {
  const { lang } = await params;
  if (!isLocale(lang)) notFound();
  const dict = await getDictionary(lang);

  return (
    <html
      lang={lang}
      dir={dirOf(lang)}
      suppressHydrationWarning
      className={`${cairo.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        <ThemeProvider
          attribute="class"
          defaultTheme="system"
          enableSystem
          storageKey="saqr-theme"
          disableTransitionOnChange
        >
          <PublicI18nProvider locale={lang} t={publicClientDictionary(dict.client)}>
            {children}
            <Toaster />
          </PublicI18nProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
