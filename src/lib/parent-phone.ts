import { toWesternDigits } from "./digits";

/**
 * A parent's phone as digits only. Any 8-15 digit number is valid (parents may live abroad);
 * `egyptian` is true when it is a mobile like `01XXXXXXXXX`. `+20…` and `0020…` become `0…`.
 */
export function normalizeParentPhone(raw: string): { digits: string; egyptian: boolean } | null {
  let s = toWesternDigits(raw).replace(/[\s\-()]/g, "");
  if (s.startsWith("+20")) s = `0${s.slice(3)}`;
  else if (s.startsWith("0020")) s = `0${s.slice(4)}`;
  else if (s.startsWith("+")) s = `00${s.slice(1)}`;
  if (!/^\d{8,15}$/.test(s)) return null;
  return { digits: s, egyptian: /^01[0125]\d{8}$/.test(s) };
}
