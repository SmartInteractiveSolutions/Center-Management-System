import type { ClientDictionary } from "./get-dictionary";

/**
 * The client-dictionary sections a page outside the admin reads, and so the only ones
 * the root layout serializes into every page. Traced from the client components those
 * pages render (`tests/i18n/public-i18n-boundary.test.ts` walks their imports):
 *
 * - `login`: the sign-in form, its own error messages (`login.errors`) included;
 * - `error`: the `[lang]/error.tsx` boundary, which also catches the admin's errors;
 * - `theme`, `language`: the theme and language switches of the site header, the login
 *   and the student and parent placeholders;
 * - `toast`: the toaster's region label (the toaster sits in the root layout).
 *
 * Everything else is the admin's: its forms and dialogs (`forms`), its shared error
 * messages (`errors`, none of which the login uses), its shell (`search`, `drawer`,
 * `branch`, `account`) and its sections. `fatal` is read by `global-error.tsx` straight
 * from the JSON, outside any provider.
 */
export const PUBLIC_CLIENT_SECTIONS = [
  "login",
  "error",
  "theme",
  "language",
  "toast",
] as const satisfies readonly (keyof ClientDictionary)[];

export type PublicClientSection = (typeof PUBLIC_CLIENT_SECTIONS)[number];

/** What a public page's client components can read; `usePublicI18n()` returns it. */
export type PublicClientDictionary = Pick<ClientDictionary, PublicClientSection>;

/** The root layout's provider payload: only `PUBLIC_CLIENT_SECTIONS` of `client`. */
export function publicClientDictionary(client: ClientDictionary): PublicClientDictionary {
  return Object.fromEntries(
    PUBLIC_CLIENT_SECTIONS.map((section) => [section, client[section]]),
  ) as PublicClientDictionary;
}
