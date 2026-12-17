import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CapacityBadge } from "@/components/groups/CapacityBadge";
import { FeeForm as RosterFeeForm, GroupRoster } from "@/components/groups/GroupRoster";
import { FeeForm as ProfileFeeForm } from "@/components/students/StudentEnrollments";
import { Dialog } from "@/components/ui/dialog";
import { I18nProvider } from "@/i18n/I18nProvider";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";
import { interpolate } from "@/i18n/interpolate";
import type { EnrollmentRow, RosterRow } from "@/server/students/enrollments";

// The roster imports server actions (database, session); a render test needs none of it.
vi.mock("server-only", () => ({}));
vi.mock("@/app/[lang]/(admin)/admin/groups/[id]/roster-actions", () => ({
  enrolCandidatesAction: vi.fn(),
  enrollStudentAction: vi.fn(),
  endEnrollmentAction: vi.fn(),
  setEnrollmentFeeAction: vi.fn(),
}));

const DICTS = { ar, en } as const;

const row = (over: Partial<RosterRow> = {}): RosterRow => ({
  enrollmentId: "e1",
  studentId: "s1",
  code: "M-000123",
  fullName: "سلمى أحمد",
  parentPhone: "01012345678",
  startDate: "2026-09-01",
  monthlyFeeOverride: null,
  ...over,
});

const render = (
  props: Partial<ComponentProps<typeof GroupRoster>> = {},
  locale: keyof typeof DICTS = "en",
) =>
  renderToStaticMarkup(
    createElement(
      I18nProvider,
      { locale, t: DICTS[locale].client } as ComponentProps<typeof I18nProvider>,
      createElement(GroupRoster, {
        groupId: "g1",
        groupFee: 20000,
        groupActive: true,
        rows: [row()],
        occupancy: { enrolled: 32, capacity: 30 },
        canEdit: true,
        ...props,
      }),
    ),
  );

/** Text as static markup escapes it. */
const esc = (text: string) => text.replaceAll("'", "&#x27;");
const hasButton = (html: string, text: string) => new RegExp(`>${text}</button>`).test(html);

describe("changing a student's fee", () => {
  it("says a month already charged stays as it is, in the group and on the profile, in both languages", () => {
    const named = { name: "م", nameEn: null };
    const enrollment: EnrollmentRow = {
      id: "e1",
      groupId: "g1",
      group: { level: named, subject: named, teacher: named, startTime: "16:00", weekdays: [6] },
      startDate: "2026-09-01",
      endDate: null,
      monthlyFeeOverride: null,
      groupFee: 20000,
    };
    const forms = [
      createElement(RosterFeeForm, { row: row(), groupFee: 20000, onDone: () => {} }),
      createElement(ProfileFeeForm, { row: enrollment, name: "م", onDone: () => {} }),
    ];
    for (const locale of ["ar", "en"] as const) {
      const { client } = DICTS[locale];
      expect(client.groups.changeFeeNote).toBeTruthy();
      for (const form of forms) {
        const html = renderToStaticMarkup(
          createElement(
            I18nProvider,
            { locale, t: client } as ComponentProps<typeof I18nProvider>,
            createElement(Dialog, { open: true }, form),
          ),
        );
        expect(html).toContain(esc(client.groups.changeFeeNote));
      }
    }
  });
});

describe("GroupRoster", () => {
  it("GroupRoster shows «32/30» as a warning and lists the ID in <bdi>", () => {
    const s = en.client.groups;
    const html = render();
    expect(html).toMatch(/data-over="true"[^>]*>.*32\/30/);
    expect(html).toContain(s.overCapacity);
    expect(html).toContain(interpolate(s.occupancy, { enrolled: "32", capacity: "30" }));
    expect(html).toContain("<bdi>M-000123</bdi>");
    expect(html).toContain("<bdi>سلمى أحمد</bdi>");
    // The name opens the student.
    expect(html).toMatch(/href="\/en\/admin\/students\/s1"[^>]*><bdi>سلمى أحمد<\/bdi><\/a>/);
    expect(html).toContain("<bdi>01012345678</bdi>");
    expect(hasButton(html, s.addStudent)).toBe(true);
    expect(hasButton(html, s.end)).toBe(true);
    expect(html).not.toMatch(/\{\w+\}/);

    const arHtml = render({}, "ar");
    expect(arHtml).toContain("32/30");
    expect(hasButton(arHtml, ar.client.groups.addStudent)).toBe(true);
    expect(arHtml).toContain(ar.client.groups.overCapacity);
  });

  it("within capacity is no warning; read-only hides «ضيف طالب» and the row actions", () => {
    const s = en.client.groups;
    const html = render({ occupancy: { enrolled: 30, capacity: 30 }, canEdit: false });
    expect(html).toMatch(/data-over="false"[^>]*>.*30\/30/);
    expect(html).not.toContain(s.overCapacity);
    expect(hasButton(html, s.addStudent)).toBe(false);
    expect(hasButton(html, s.end)).toBe(false);
  });

  it("shows a fee override, the empty state, and no «ضيف طالب» on a stopped group", () => {
    const s = en.client.groups;
    expect(render({ rows: [row({ monthlyFeeOverride: 15050 })] })).toContain(
      interpolate(s.customFee, { fee: "EGP 150.50" }),
    );
    const empty = render({ rows: [], occupancy: { enrolled: 0, capacity: 30 }, groupActive: false });
    expect(empty).toContain(s.rosterEmpty);
    expect(hasButton(empty, s.addStudent)).toBe(false);
    expect(empty).toContain(esc(s.stoppedNoAdd));
  });
});

describe("CapacityBadge", () => {
  it("is a plain count within capacity and a warning above it", () => {
    const t = en.client.groups;
    const within = renderToStaticMarkup(createElement(CapacityBadge, { enrolled: 12, capacity: 30, locale: "en", t }));
    expect(within).toContain("12/30");
    expect(within).toContain('data-over="false"');
    const over = renderToStaticMarkup(createElement(CapacityBadge, { enrolled: 32, capacity: 30, locale: "en", t }));
    expect(over).toContain('data-over="true"');
    expect(over).toContain(t.overCapacity);
  });
});
