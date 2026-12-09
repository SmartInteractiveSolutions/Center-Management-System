import { describe, expect, it } from "vitest";
import { formatError } from "@/i18n/format-error";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";

const busy = {
  code: "roomBusy" as const,
  params: {
    room: "القاعة 2",
    day: { weekday: 6 },
    from: { time: "16:00" },
    to: { time: "17:30" },
    group: { names: [{ name: "رياضيات", nameEn: "Math" }, { name: "الصف الثالث", nameEn: "Grade 3" }] },
  },
};

const FSI = "⁨";
const PDI = "⁩";
const iso = (t: string) => `${FSI}${t}${PDI}`;

describe("formatError", () => {
  it("formats roomBusy in Arabic, naming the group in Arabic", () => {
    expect(formatError(ar.client.errors, "ar", busy)).toBe(
      `${iso("القاعة 2")} محجوزة يوم السبت من 4:00 م إلى 5:30 م لمجموعة ${iso("رياضيات الصف الثالث")}`,
    );
  });
  it("formats roomBusy in English, naming the group in English", () => {
    expect(formatError(en.client.errors, "en", busy)).toBe(
      `${iso("القاعة 2")} is booked on Saturday from 4:00 pm to 5:30 pm by ${iso("Math Grade 3")}.`,
    );
  });
  it("falls back to the Arabic name when there is no English one", () => {
    const e = { ...busy, params: { ...busy.params, group: { names: [{ name: "علوم" }, { name: "الصف", nameEn: " " }] } } };
    expect(formatError(en.client.errors, "en", e)).toContain(iso("علوم الصف"));
  });
  it("never leaves a placeholder in the text", () => {
    for (const [t, l] of [[ar.client.errors, "ar"], [en.client.errors, "en"]] as const) {
      expect(formatError(t, l, busy)).not.toMatch(/[{}]/);
    }
  });
  it("interpolates plain params", () => {
    expect(formatError(en.client.errors, "en", { code: "tooLong", params: { max: 80 } })).toBe(
      "Use 80 characters or fewer.",
    );
  });
  it("formats a code without params", () => {
    expect(formatError(en.client.errors, "en", { code: "forbidden" })).toBe(
      "You don't have permission to do this.",
    );
  });
});
