import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RecipientsTable } from "@/components/campaigns/RecipientsTable";
import ar from "@/i18n/dictionaries/ar.json";

const t = ar.client.campaigns;
const ID = "11111111-1111-4111-8111-111111111111";
const counts = { pending: 0, sending: 0, queued: 0, sent: 1, unconfirmed: 0, failed: 1, skipped: 0 };
const render = (filter: "failed" | null) =>
  renderToStaticMarkup(
    createElement(RecipientsTable, { campaignId: ID, rows: [], counts, total: 2, filter, page: 1, pageCount: 1, locale: "ar", t }),
  );

describe("RecipientsTable", () => {
  it("downloads the numbers being shown: all of them, or only those of the chosen status", () => {
    expect(render(null)).toContain(`href="/api/campaigns/results?id=${ID}"`);
    expect(render("failed")).toContain(`href="/api/campaigns/results?id=${ID}&amp;status=failed"`);
    expect(render(null)).toContain(t.results.download);
    expect(render(null)).toContain("download");
  });
});
