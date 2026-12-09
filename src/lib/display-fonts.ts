import { Aref_Ruqaa, Caveat } from "next/font/google";

// The display faces shared by the login and the public website: the name in Aref Ruqaa;
// Caveat for the Latin glyphs. Only those pages import this, so only they load the fonts.
export const arefRuqaa = Aref_Ruqaa({
  variable: "--font-aref-ruqaa",
  subsets: ["arabic", "latin"],
  weight: ["400", "700"],
});
export const caveat = Caveat({
  variable: "--font-caveat",
  subsets: ["latin"],
  weight: ["500", "700"],
});
