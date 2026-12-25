/** The Windows desktop app's installer, as the account menu links to it. */
export interface DesktopApp {
  /** A public Vercel Blob https URL to `SaqrCenter-Setup-<version>.exe`. */
  url: string;
  /** From the file name; null when the name carries none. */
  version: string | null;
}

/** What the desktop app's sender takes and says (`desktop/main.js` checks who asks). */
export interface DesktopSender {
  /** Which sending computer this is, or null when it isn't one. */
  status: () => Promise<{ senderId: string | null }>;
  /** Keeps the key `createSender` gave and starts sending with it. */
  register: (key: { id: string; token: string }) => Promise<{ ok: boolean }>;
  /** Checks in with the site now rather than at the next look. */
  wake: () => Promise<void>;
}

declare global {
  interface Window {
    /** Exposed by the desktop app's preload, and only inside the app (`desktop/preload.js`). */
    saqrDesktop?: {
      version: string;
      print: (options?: unknown) => Promise<unknown>;
      /** Missing before version 1.1.0. */
      sender?: DesktopSender;
    };
  }
}

const BLOB_HOST_SUFFIX = ".public.blob.vercel-storage.com";
/** Blob may append a random suffix before `.exe`: `SaqrCenter-Setup-1.0.0-AbC123.exe`. */
const VERSION_IN_NAME = /SaqrCenter-Setup-(\d+\.\d+\.\d+)(?:-[A-Za-z0-9]+)?\.exe$/;

/**
 * `DESKTOP_APP_URL` checked: https, a public Blob store's host, a path ending `.exe`.
 * Anything else (missing, empty, another host) is null, and the menu leaves the item out.
 */
export function parseDesktopAppUrl(raw: string | undefined): DesktopApp | null {
  const value = raw?.trim();
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  if (!url.hostname.endsWith(BLOB_HOST_SUFFIX)) return null;
  if (!url.pathname.endsWith(".exe")) return null;
  return { url: url.href, version: VERSION_IN_NAME.exec(url.pathname)?.[1] ?? null };
}

/** True inside the desktop app: its preload exposes `window.saqrDesktop`. False on the server. */
export function inDesktopApp(): boolean {
  return typeof window !== "undefined" && window.saqrDesktop != null;
}
