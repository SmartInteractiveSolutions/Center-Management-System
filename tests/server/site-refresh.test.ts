import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ADMIN = join(process.cwd(), "src", "app", "[lang]", "(admin)", "admin");
const read = (dir: string) => readFileSync(join(ADMIN, dir, "actions.ts"), "utf8");

/** Actions files whose saves change what the public website shows. A new actions file is a conscious choice. */
const PUBLIC_ACTION_DIRS = ["branches", "teachers", "groups", "settings"];
/** Exported actions that only read, so they have nothing to refresh. */
const READ_ONLY = new Set(["branchCountsAction", "testWhatsAppConnectionAction"]);
/** Saving actions in those files whose data never reaches the public website (a branch's WhatsApp connection). */
const NOT_PUBLIC = new Set(["saveWhatsAppConnectionAction", "deleteWhatsAppConnectionAction"]);

function exportedActions(source: string): { name: string; body: string }[] {
  return source
    .split("export async function ")
    .slice(1)
    .map((chunk) => ({ name: chunk.slice(0, chunk.indexOf("(")).trim(), body: chunk }));
}

describe("public cache refresh on admin saves", () => {
  for (const dir of PUBLIC_ACTION_DIRS) {
    it(`${dir}: every saving action calls refreshSite()`, () => {
      const actions = exportedActions(read(dir));
      expect(actions.length).toBeGreaterThan(0);
      for (const { name, body } of actions) {
        if (READ_ONLY.has(name) || NOT_PUBLIC.has(name)) continue;
        expect(body, `${dir}/${name}`).toContain("refreshSite(");
      }
    });
  }

  it("rooms are never public: their actions do not import refreshSite", () => {
    expect(read("rooms")).not.toContain("refreshSite");
  });
});
