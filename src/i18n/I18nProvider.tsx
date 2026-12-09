"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { Locale } from "./config";
import type { ClientDictionary } from "./get-dictionary";
import type { PublicClientDictionary } from "./public-client";

type I18nValue = { locale: Locale; t: ClientDictionary };
type PublicI18nValue = { locale: Locale; t: PublicClientDictionary };

/** `full` says whether `t` is the whole client dictionary or only its public part. */
type Context =
  | { locale: Locale; t: ClientDictionary; full: true }
  | { locale: Locale; t: PublicClientDictionary; full: false };

const I18nContext = createContext<Context | null>(null);

/**
 * The root layout's provider: only the public client strings (`PUBLIC_CLIENT_SECTIONS`),
 * so a website page doesn't ship the admin's vocabulary. Read with `usePublicI18n()`.
 */
export function PublicI18nProvider({
  locale,
  t,
  children,
}: PublicI18nValue & { children: ReactNode }) {
  return <I18nContext.Provider value={{ locale, t, full: false }}>{children}</I18nContext.Provider>;
}

/** The admin layout's provider: the whole client dictionary. Read with `useI18n()`. */
export function I18nProvider({ locale, t, children }: I18nValue & { children: ReactNode }) {
  return <I18nContext.Provider value={{ locale, t, full: true }}>{children}</I18nContext.Provider>;
}

/** For components that render outside the admin too: the public strings, under either provider. */
export function usePublicI18n(): PublicI18nValue {
  const value = useContext(I18nContext);
  if (!value) throw new Error("usePublicI18n must be used inside <PublicI18nProvider>");
  return value;
}

/** For admin components only: the whole client dictionary, from the admin layout's provider. */
export function useI18n(): I18nValue {
  const value = useContext(I18nContext);
  if (!value) throw new Error("useI18n must be used inside <I18nProvider>");
  if (!value.full) {
    throw new Error(
      "useI18n needs the admin's full dictionary, but only the public one is here; use usePublicI18n",
    );
  }
  return value;
}
