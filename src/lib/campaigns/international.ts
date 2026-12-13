import { parsePhoneNumberFromString } from "libphonenumber-js/mobile";
import type { InternationalParser } from "./recipients";

const E164 = /^\+[1-9]\d{6,14}$/;

/**
 * A number written with its country code (`+9665…`, digits only) as E.164, when it is a valid
 * mobile in that country; otherwise null. Egypt (+20) is never handled here: Egyptian numbers
 * have their own rules and are stored as `01XXXXXXXXX`.
 *
 * Uses libphonenumber-js's mobile metadata. The server imports this module normally; the
 * builder loads it with `loadInternational()` so the page's first load doesn't carry it.
 */
export const parseInternational: InternationalParser = (candidate) => {
  const phone = parsePhoneNumberFromString(candidate);
  if (!phone || phone.countryCallingCode === "20" || !phone.isValid()) return null;
  const type = phone.getType();
  if (type !== undefined && type !== "MOBILE" && type !== "FIXED_LINE_OR_MOBILE") return null;
  return E164.test(phone.number) ? phone.number : null;
};
