import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrateTo } from "../helpers/migrate-to";
import { migrationsFolder } from "../helpers/test-db";

/** Migration 0013: a campaign's single attachment moves to campaign_attachments; recipients get parts_sent. */
describe("migration 0013 campaign attachments", () => {
  let client: PGlite;
  let withMedia: string;
  let without: string;

  beforeAll(async () => {
    client = new PGlite();
    await migrateTo(client, 12);
    const { rows: centers } = await client.query<{ id: string }>(
      `insert into centers (code, name, code_prefix) values ('miami', 'ميامي', 'M') returning id`,
    );
    const center = centers[0].id;
    const { rows } = await client.query<{ id: string; name: string }>(
      `insert into campaigns (center_id, name, message, media_url, media_kind, media_mimetype, media_name)
       values ($1, 'a', 'hi', 'https://x.public.blob.vercel-storage.com/campaigns/f.pdf', 'file', 'application/pdf', 'f.pdf'),
              ($1, 'b', 'hi', null, null, null, null)
       returning id, name`,
      [center],
    );
    withMedia = rows.find((r) => r.name === "a")!.id;
    without = rows.find((r) => r.name === "b")!.id;
    await client.query(
      `insert into campaign_recipients (campaign_id, center_id, mobile, position) values ($1, $2, '01012345678', 0)`,
      [withMedia, center],
    );
    await migrate(drizzle(client), { migrationsFolder });
  });

  afterAll(async () => {
    await client.close();
  });

  it("copies the old attachment as position 0 and nothing for a campaign without one", async () => {
    const { rows } = await client.query(
      `select campaign_id, position, kind, url, mimetype, file_name from campaign_attachments order by campaign_id`,
    );
    expect(rows).toEqual([
      {
        campaign_id: withMedia,
        position: 0,
        kind: "file",
        url: "https://x.public.blob.vercel-storage.com/campaigns/f.pdf",
        mimetype: "application/pdf",
        file_name: "f.pdf",
      },
    ]);
    expect(rows.some((r) => (r as { campaign_id: string }).campaign_id === without)).toBe(false);
  });

  it("gives existing recipients parts_sent 0 and keeps their numbers valid", async () => {
    const { rows } = await client.query<{ parts_sent: number; mobile: string }>(`select parts_sent, mobile from campaign_recipients`);
    expect(rows).toEqual([{ parts_sent: 0, mobile: "01012345678" }]);
  });
});
