/** An https link to Google Maps (full or short form). */
export function isMapUrl(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.username || u.password) return false;
  const host = u.hostname.toLowerCase();
  const path = u.pathname;
  if (host === "google.com" || host === "www.google.com") return path === "/maps" || path.startsWith("/maps/");
  if (host === "maps.google.com") return true;
  if (host === "maps.app.goo.gl") return path.length > 1;
  if (host === "goo.gl") return path === "/maps" || path.startsWith("/maps/");
  return false;
}
