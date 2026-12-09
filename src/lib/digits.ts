/** Maps Arabic-Indic (U+0660-0669) and Persian (U+06F0-06F9) digits to 0-9. */
export function toWesternDigits(s: string): string {
  return s.replace(/[\u0660-\u0669\u06F0-\u06F9]/g, (c) => {
    const code = c.charCodeAt(0);
    return String(code >= 0x06f0 ? code - 0x06f0 : code - 0x0660);
  });
}

/** A whole number of up to six digits, or null. */
export function parseWholeNumber(raw: string): number | null {
  const s = toWesternDigits(raw).trim();
  return /^\d{1,6}$/.test(s) ? Number(s) : null;
}
