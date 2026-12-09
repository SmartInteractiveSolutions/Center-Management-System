import { describe, expect, it } from "vitest";
import { groupDisplayName } from "@/lib/group-name";

const p = {
  level: { name: "الصف الأول" },
  subject: { name: "رياضيات", nameEn: "Math" },
  teacher: { name: "محمد" },
  startTime: "16:00",
  weekdays: [2, 6],
};

describe("groupDisplayName", () => {
  it("builds the Arabic name", () => {
    expect(groupDisplayName(p, "ar")).toBe("الصف الأول – رياضيات – 4:00 م – السبت، الثلاثاء – محمد");
  });
  it("uses English names where filled", () => {
    expect(groupDisplayName(p, "en")).toBe("الصف الأول – Math – 4:00 pm – Saturday, Tuesday – محمد");
  });
});
