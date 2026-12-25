"use strict";

const { test, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHost } = require("../lib/sender/host");

let dir;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "saqr-host-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const SITE = "https://site";
const KEY = { id: "11111111-1111-4111-8111-111111111111", token: "A".repeat(43) };
const flip = (b) => Buffer.from(b.map((x) => x ^ 0x5a));
const safeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => flip(Buffer.from(s)),
  decryptString: (b) => flip(b).toString(),
};

function make(over = {}) {
  const children = [];
  const states = [];
  const host = createHost({
    dir,
    version: "1.1.0",
    safeStorage,
    fork: () => {
      const child = new EventEmitter();
      child.got = [];
      child.killed = false;
      child.postMessage = (m) => {
        child.got.push(m);
        if (m.type === "stop") setImmediate(() => child.emit("message", { type: "stopped" }));
      };
      child.kill = () => {
        child.killed = true;
        setImmediate(() => child.emit("exit", 0));
      };
      children.push(child);
      return child;
    },
    onChange: (s) => states.push(s),
    ...over,
  });
  return { host, children, states };
}
const wait = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

test("does nothing on a computer that doesn't send", () => {
  const { host, children } = make();
  host.start();
  assert.equal(children.length, 0);
  assert.equal(host.active(), false);
  assert.deepEqual(host.status(SITE), { senderId: null });
  host.wake();
});

test("keeps the key encrypted, for the site it came from, and goes on with it after a restart", async () => {
  const { host, children } = make();
  host.start();
  assert.deepEqual(await host.register(SITE, KEY), { ok: true });
  assert.deepEqual(host.status(SITE), { senderId: KEY.id });
  assert.deepEqual(host.status("https://other"), { senderId: null });
  const file = fs.readFileSync(path.join(dir, "sender.json"), "utf8");
  assert.ok(!file.includes(KEY.token));
  assert.equal(children[0].got[0].token, KEY.token);
  assert.equal(children[0].got[0].url, SITE);

  const again = make();
  again.host.start();
  assert.deepEqual(again.children[0].got[0], children[0].got[0]);
  await host.stop();
  assert.ok(children[0].killed);
  assert.equal(children[0].got.at(-1).forget, false);
  assert.ok(fs.existsSync(path.join(dir, "sender.json")));
});

test("refuses what isn't a key, and a Windows that can't encrypt", async () => {
  const { host } = make();
  for (const bad of [null, 5, {}, { id: "x", token: KEY.token }, { ...KEY, token: "short" }, { ...KEY, token: `${KEY.token}\n` }]) {
    assert.deepEqual(await host.register(SITE, bad), { ok: false });
  }
  const none = make({ safeStorage: { ...safeStorage, isEncryptionAvailable: () => false } });
  assert.deepEqual(await none.host.register(SITE, KEY), { ok: false });
  assert.deepEqual(fs.readdirSync(dir), []);
});

test("removed on the site: forgets the key and the logins", async () => {
  const { host, children, states } = make();
  await host.register(SITE, KEY);
  fs.mkdirSync(path.join(dir, "sender", "phones"), { recursive: true });
  children[0].emit("message", { type: "removed" });
  await wait(20);
  assert.equal(host.active(), false);
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.equal(states.at(-1).active, false);
  assert.equal(children.length, 1);
});

test("a new key takes the old one's place, its phones logged out first", async () => {
  const { host, children } = make();
  await host.register(SITE, KEY);
  const next = { ...KEY, id: "22222222-2222-4222-8222-222222222222" };
  assert.deepEqual(await host.register(SITE, next), { ok: true });
  assert.equal(children[0].got.at(-1).forget, true);
  assert.deepEqual(host.status(SITE), { senderId: next.id });
  assert.notEqual(children[1].got[0].key, children[0].got[0].key);
});

test("a worker that dies is started again; what an old one says is ignored", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { host, children, states } = make();
  await host.register(SITE, KEY);
  children[0].emit("message", { type: "status", online: true, sending: false, nextMs: 15_000 });
  assert.deepEqual(states.at(-1), { active: true, online: true, busy: true });
  children[0].emit("message", { type: "status", online: true, sending: false, nextMs: 1_800_000 });
  assert.equal(states.at(-1).busy, false);
  children[0].emit("exit", 1);
  assert.deepEqual(states.at(-1), { active: true, online: false, busy: false });
  t.mock.timers.tick(2_000);
  assert.equal(children.length, 2);
  children[0].emit("message", { type: "removed" });
  assert.equal(host.active(), true);
  children[1].emit("exit", 1);
  t.mock.timers.tick(2_000);
  assert.equal(children.length, 2);
  t.mock.timers.tick(8_000);
  assert.equal(children.length, 3);
});

test("makes previews only of its own files", async () => {
  const asked = [];
  const { host, children } = make({ makeThumbnail: (f) => (asked.push(f), { width: 1 }) });
  await host.register(SITE, KEY);
  const own = path.join(dir, "sender", "files", "a");
  children[0].emit("message", { type: "thumbnail", id: 1, file: own });
  children[0].emit("message", { type: "thumbnail", id: 2, file: path.join(dir, "sender", "..", "sender.json") });
  await wait();
  assert.deepEqual(asked, [own]);
  assert.deepEqual(children[0].got.slice(-2).sort((a, b) => a.id - b.id), [{ type: "thumbnail", id: 1, value: { width: 1 } }, { type: "thumbnail", id: 2, value: null }]);
});
