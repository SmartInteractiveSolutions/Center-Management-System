"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createEngine } = require("../lib/sender/engine");

const turnOver = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
};

function make(over = {}) {
  const bodies = [];
  const answers = [];
  const waits = [];
  const entries = new Map();
  const journal = {
    results: () => [...entries].flatMap(([claim, r]) => (r ? [{ claim, ...r }] : [])),
    busy: () => [...entries].flatMap(([claim, r]) => (r ? [] : [claim])),
    add: (claims) => claims.filter((c) => !entries.has(c) && entries.set(c, null)),
    sending: () => {},
    took: () => {},
    finish: (claim, outcome, error) => entries.set(claim, { outcome, error }),
    drop: (claims) => claims.forEach((c) => entries.delete(c)),
    clear: () => entries.clear(),
  };
  const phones = { applied: [], apply: async (l) => phones.applied.push(l), report: () => [{ id: "p", state: "connected" }], send: async () => ({ outcome: "sent" }) };
  let clock = 1000;
  const engine = createEngine({
    version: "1.1.0",
    sync: async (body) => {
      bodies.push(body);
      const a = answers.shift() ?? { answer: { phones: [], jobs: [], nextMs: 60_000 } };
      if (a instanceof Error) throw a;
      return a;
    },
    phones,
    journal,
    now: () => clock,
    timers: { set: (fn, ms) => waits.push(ms), clear: () => {}, sleep: async () => {} },
    ...over,
  });
  return { engine, bodies, answers, waits, entries, phones, setClock: (t) => (clock = t) };
}
const job = (claim, parts = 1) => ({ claim, phoneId: "p", mobile: "01012345678", parts: Array.from({ length: parts }, () => ({ kind: "text", text: "Hi" })) });

test("check-ins are numbered upwards, also when the clock goes back, and carry on above the server's number", async () => {
  const w = make();
  await w.engine.check();
  await w.engine.check();
  w.setClock(5);
  await w.engine.check();
  assert.deepEqual(w.bodies.map((b) => b.turn), [1000, 1001, 1002]);
  w.answers.push({ stale: 9_000 });
  await w.engine.check();
  assert.equal(w.waits.at(-1), 300);
  await w.engine.check();
  assert.equal(w.bodies.at(-1).turn, 9_001);
});

test("sends what it is handed, tells the result until the server has it, and doesn't take a job twice", async () => {
  const w = make();
  let sent = 0;
  w.phones.send = async () => (sent++, { outcome: "sent" });
  w.answers.push({ answer: { phones: [], jobs: [job("a", 2)], nextMs: 60_000 } });
  await w.engine.check();
  await turnOver();
  assert.equal(sent, 2);
  w.answers.push(new Error("no internet"));
  await w.engine.check();
  assert.equal(w.waits.at(-1), 5_000);
  w.answers.push({ answer: { phones: [], jobs: [], nextMs: 60_000 } });
  await w.engine.check();
  assert.deepEqual(w.bodies.slice(1).map((b) => b.results.map((r) => r.claim)), [["a"], ["a"]]);
  await w.engine.check();
  assert.deepEqual(w.bodies.at(-1).results, []);
});

test("while a number is being sent its phone isn't ready; a fault in the phone's code is unsure, not lost", async () => {
  const w = make();
  let fail;
  w.phones.send = () => new Promise((_, reject) => (fail = reject));
  w.answers.push({ answer: { phones: [], jobs: [job("a")], nextMs: 60_000 } });
  await w.engine.check();
  await w.engine.check();
  assert.deepEqual([w.bodies[1].phones[0].ready, w.bodies[1].busy], [false, ["a"]]);
  fail(new Error("boom"));
  await turnOver();
  assert.equal(w.entries.get("a").outcome, "unsure");
});

test("closing lets the message being sent finish, sends no more of that number, and says so", async () => {
  const w = make();
  let finish;
  let sent = 0;
  w.phones.send = () => new Promise((resolve) => (sent++, (finish = () => resolve({ outcome: "sent" }))));
  w.answers.push({ answer: { phones: [], jobs: [job("a", 3)], nextMs: 60_000 } });
  await w.engine.check();
  const stopping = w.engine.stop();
  finish();
  await stopping;
  assert.equal(sent, 1);
  await w.engine.tell();
  assert.equal(w.bodies.at(-1).results[0].outcome, "notSent");
  assert.equal(w.bodies.at(-1).phones[0].ready, false);
  assert.equal(w.entries.size, 0);
});

test("taken off the site: the phones are logged out, and it stays quiet", async () => {
  let removed = 0;
  const w = make({ onRemoved: () => removed++ });
  w.answers.push({ removed: true });
  await w.engine.check();
  assert.deepEqual(w.phones.applied, [[]]);
  assert.equal(removed, 1);
  await w.engine.check();
  assert.equal(w.bodies.length, 1);
});
