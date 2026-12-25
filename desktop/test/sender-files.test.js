"use strict";

const { test, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Journal } = require("../lib/sender/journal");
const { createLogins } = require("../lib/sender/logins");
const { createMedia, isCampaignFile } = require("../lib/sender/media");
const { createSite, watchSignal } = require("../lib/sender/site");

let dir;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "saqr-sender-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const ID = "11111111-1111-4111-8111-111111111111";
const URL_A = "https://abc.public.blob.vercel-storage.com/campaigns/a.png";

test("the journal: after a crash, a message that was on its way is unsure and one not started was not sent", () => {
  const file = path.join(dir, "journal.json");
  const j = new Journal(file);
  j.add(["a", "b", "c", "d"]);
  j.sending("a");
  j.sending("b");
  j.took("b");
  j.sending("c");
  j.took("c");
  j.finish("c", "sent");
  const after = new Journal(file);
  assert.deepEqual(
    after.results().map((r) => [r.claim, r.outcome, r.taken]),
    [["a", "unsure", 0], ["b", "notSent", 1], ["c", "sent", 1], ["d", "notSent", 0]],
  );
  assert.deepEqual(after.busy(), []);
  after.drop(["a", "b", "c", "d"]);
  assert.deepEqual(new Journal(file).results(), []);
});

test("the journal: a job it can't write down isn't taken, and a message it can't write down doesn't go", () => {
  const j = new Journal(path.join(dir, "journal.json"));
  const save = j.save.bind(j);
  j.save = () => {
    throw new Error("the disk is full");
  };
  assert.throws(() => j.add(["a"]));
  assert.deepEqual(j.busy(), []);
  j.save = save;
  assert.deepEqual(j.add(["a"]), ["a"]);
  assert.deepEqual(j.add(["a"]), []);
  j.save = () => {
    throw new Error("the disk is full");
  };
  assert.throws(() => j.sending("a"));
  j.save = save;
  j.finish("a", "notSent");
  assert.equal(new Journal(path.join(dir, "journal.json")).results()[0].outcome, "notSent");
});

test("the journal: a damaged file never lets the server hand its jobs out again; a missing one is a fresh start", () => {
  const file = path.join(dir, "journal.json");
  assert.deepEqual(new Journal(file).busy(), []);
  for (const damaged of ["", "\0\0\0", "{}", "[1"]) {
    fs.writeFileSync(file, damaged);
    const j = new Journal(file);
    assert.equal(j.busy(), undefined, JSON.stringify(damaged));
    assert.deepEqual(j.add(["a"]), ["a"]);
  }
});

const baileysReady = import("baileys");

test("logins: kept encrypted, opened again for the same link only, and erased", async () => {
  const baileys = await baileysReady;
  const key = crypto.randomBytes(32);
  const logins = createLogins({ dir, key, baileys });
  const login = logins.open(ID, "link-1");
  login.creds.me = { id: "201012345678:3@s.whatsapp.net" };
  login.save();
  await login.keys.set({ session: { "201099999999.0": Buffer.from("secret-session"), gone: Buffer.from("x") } });
  await login.keys.set({ session: { gone: null } });
  await login.keys.set({ "app-state-sync-key": { k1: { keyData: Buffer.from("abc") } } });

  const again = createLogins({ dir, key, baileys }).open(ID, "link-1");
  assert.equal(again.creds.me.id, "201012345678:3@s.whatsapp.net");
  assert.deepEqual(again.creds.noiseKey, login.creds.noiseKey);
  const got = await again.keys.get("session", ["201099999999.0", "gone", "never"]);
  assert.deepEqual(Object.keys(got), ["201099999999.0"]);
  assert.equal(Buffer.from(got["201099999999.0"]).toString(), "secret-session");
  assert.equal(Buffer.from((await again.keys.get("app-state-sync-key", ["k1"])).k1.keyData).toString(), "abc");

  // Nothing readable on the disk, file names included.
  const names = fs.readdirSync(path.join(dir, ID));
  assert.ok(!names.join().includes("2010"));
  for (const name of names) assert.ok(!fs.readFileSync(path.join(dir, ID, name)).includes("2010"), name);

  // Another key, or damage, reads as nothing rather than failing.
  assert.equal(createLogins({ dir, key: crypto.randomBytes(32), baileys }).linkOf(ID), null);
  assert.equal(logins.linkOf(ID), "link-1");
  assert.deepEqual(logins.ids(), [ID]);

  const fresh = logins.open(ID, "link-2");
  assert.equal(fresh.creds.me, undefined);
  assert.deepEqual(await fresh.keys.get("session", ["201099999999.0"]), {});
  logins.erase(ID);
  assert.deepEqual(logins.ids(), []);
  assert.throws(() => logins.open("../..", "x"));
});

test("media: only the site's own storage, once each, and gone is told from not now", async () => {
  for (const bad of ["http://abc.public.blob.vercel-storage.com/a", "https://evil.com/a", "https://public.blob.vercel-storage.com.evil.com/a", "file:///c:/x", "x", "https://u:p@abc.public.blob.vercel-storage.com/a"]) {
    assert.equal(isCampaignFile(bad), false, bad);
  }
  let calls = 0;
  let answer = () => new Response("picture");
  const media = createMedia({ dir, fetchImpl: async () => (calls++, answer()) });
  assert.equal((await media.get("https://evil.com/a")).gone, true);
  assert.equal(calls, 0);
  const [a, b] = await Promise.all([media.get(URL_A), media.get(URL_A)]);
  assert.equal(fs.readFileSync(a.path, "utf8"), "picture");
  assert.equal(b.path, a.path);
  assert.equal((await media.get(URL_A)).path, a.path);
  assert.equal(calls, 1);

  answer = () => new Response("", { status: 404 });
  assert.equal((await media.get(`${URL_A}2`)).gone, true);
  for (const later of [() => new Response("", { status: 503 }), () => Promise.reject(new Error("offline"))]) {
    answer = later;
    const r = await media.get(`${URL_A}2`);
    assert.equal(r.gone, undefined);
    assert.ok(r.error);
  }
  assert.equal(fs.readdirSync(dir).length, 1);
  media.sweep(Date.now() + 24 * 3600_000);
  assert.equal(fs.readdirSync(dir).length, 1);
  media.sweep(Date.now() + 3 * 24 * 3600_000);
  assert.equal(fs.readdirSync(dir).length, 0);
});

test("the site: only its own word takes the key back; anything unusable is no answer", async () => {
  let res;
  let asked;
  const site = createSite({ url: "https://site", token: "key", fetchImpl: async (url, init) => ((asked = { url, init }), res) });
  const good = { phones: [], jobs: [], nextMs: 1000 };
  res = Response.json(good);
  assert.deepEqual(await site.sync({ x: 1 }), { answer: good });
  assert.equal(asked.url, "https://site/api/sender/sync");
  assert.equal(asked.init.headers.authorization, "Bearer key");
  assert.equal(asked.init.body, '{"x":1}');
  res = Response.json({ removed: true }, { status: 401 });
  assert.deepEqual(await site.sync({}), { removed: true });
  res = Response.json({ stale: 7 }, { status: 409 });
  assert.deepEqual(await site.sync({}), { stale: 7 });
  for (const bad of [
    new Response("<html>", { status: 401 }), Response.json({}, { status: 401 }), Response.json({ removed: true }), new Response("<html>"),
    Response.json({ ...good, jobs: null }), new Response(null, { status: 500 }), Response.json(good, { status: 502 }),
  ]) {
    res = bad;
    await assert.rejects(site.sync({}));
  }
});

test("the signal: only a new value wakes the check-in, and a lost look changes nothing", async () => {
  const values = ["a", "a", new Error("offline"), "a", "b", "b"];
  let woken = 0;
  await new Promise((resolve) => {
    const stop = watchSignal({
      everyMs: 1,
      onChange: () => woken++,
      read: async () => {
        const v = values.shift();
        if (v === undefined) {
          stop();
          resolve();
          return null;
        }
        if (v instanceof Error) throw v;
        return v;
      },
    });
  });
  assert.equal(woken, 1);
});
