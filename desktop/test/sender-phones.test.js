"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { createPhones, toDigits, ANSWER_MS, LOOKUP_MS, SEND_MS } = require("../lib/sender/phones");

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const turn = () => new Promise((resolve) => setImmediate(resolve));

/** A clock the test moves, a fake WhatsApp whose sockets the test drives, and logins in memory. */
function world() {
  let now = 0;
  const due = new Set();
  const timers = {
    set: (fn, ms) => {
      const t = { fn, at: now + ms };
      due.add(t);
      return t;
    },
    clear: (t) => due.delete(t),
    now: () => now,
  };
  const pass = async (ms) => {
    const end = now + ms;
    for (;;) {
      await turn();
      const t = [...due].filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!t) break;
      now = t.at;
      due.delete(t);
      t.fn();
    }
    now = end;
    await turn();
  };
  const sockets = [];
  const kept = new Map();
  let lastId = 0;
  const baileys = {
    Browsers: { windows: (b) => ["Windows", b, "10"] },
    DisconnectReason: { loggedOut: 401, forbidden: 403, multideviceMismatch: 411, restartRequired: 515, timedOut: 408 },
    NACK_REASONS: { SenderReachoutTimelocked: 777 },
    generateMessageIDV2: () => `M${++lastId}`,
    makeCacheableSignalKeyStore: (k) => k,
    fetchLatestWaWebVersion: async () => ({ version: [2, 3000, 9] }),
    makeWASocket: (config) => {
      const sock = {
        config,
        ev: new EventEmitter(),
        ws: new EventEmitter(),
        user: config.auth.creds.me,
        ended: false,
        loggedOut: false,
        sent: [],
        lookups: [],
        /** What a send does: by default handed over at once, and the test answers. */
        relay: async () => {},
        before: async () => {},
        onWhatsApp: async (n) => (sock.lookups.push(n), [{ jid: `${n}@s.whatsapp.net`, exists: true }]),
        sendMessage: async (jid, content, { messageId }) => {
          await sock.before();
          config.patchMessageBeforeSending({});
          sock.sent.push({ jid, content, messageId });
          await sock.relay();
        },
        end: () => (sock.ended = true),
        logout: async () => (sock.loggedOut = true),
        open: (number = "201000000001") => {
          sock.ev.emit("creds.update", { me: { id: `${number}:5@s.whatsapp.net` } });
          sock.ev.emit("connection.update", { connection: "open" });
        },
        close: (code) => sock.ev.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: code } } } }),
        ack: (error, id = sock.sent.at(-1).messageId) => sock.ws.emit("CB:ack,class:message", { attrs: { id, ...(error ? { error } : {}) } }),
      };
      sockets.push(sock);
      return sock;
    },
  };
  const logins = {
    linkOf: (id) => kept.get(id)?.link ?? null,
    ids: () => [...kept.keys()],
    erase: (id) => kept.delete(id),
    open: (id, link) => {
      if (kept.get(id)?.link !== link) kept.set(id, { link, creds: {} });
      const k = kept.get(id);
      return { creds: k.creds, save: () => {}, keys: {} };
    },
  };
  let changes = 0;
  const files = {};
  const phones = createPhones({
    baileys,
    logins,
    media: { get: async (url) => files[url] ?? { path: `/files/${url}` } },
    thumbnail: async () => ({ jpegThumbnail: "c21hbGw=", width: 10, height: 5 }),
    onChange: () => changes++,
    timers,
  });
  return { phones, sockets, kept, pass, files, timers, changes: () => changes, last: () => sockets.at(-1) };
}
const text = { kind: "text", text: "Hi" };
const state = (w, id = A) => w.phones.report().find((p) => p.id === id);

async function linked() {
  const w = world();
  await w.phones.apply([{ id: A, want: "link", link: "L1" }]);
  w.last().open();
  return w;
}

test("numbers: Egyptian ones get their country code, others lose the plus", () => {
  assert.equal(toDigits("01012345678"), "201012345678");
  assert.equal(toDigits("+966501234567"), "966501234567");
});

test("linking: shows each code, renews it when it runs out, reconnects after the scan, then says the number", async () => {
  const w = world();
  await w.phones.apply([{ id: A, want: "link", link: "L1" }]);
  assert.deepEqual(state(w), { id: A, link: "L1", state: "linking", mobile: null, qr: null });
  w.last().ev.emit("connection.update", { qr: "code-1" });
  assert.equal(state(w).qr, "code-1");
  w.last().close(408);
  assert.equal(state(w).state, "linking");
  assert.equal(state(w).qr, null);
  await w.pass(300);
  assert.equal(w.sockets.length, 2);
  w.last().ev.emit("connection.update", { qr: "code-2" });
  // Scanned: WhatsApp gives the login and asks for a new connection.
  w.last().ev.emit("creds.update", { me: { id: "201000000001:5@s.whatsapp.net" } });
  w.last().close(515);
  await w.pass(300);
  assert.equal(w.sockets.length, 3);
  w.last().open();
  assert.deepEqual(state(w), { id: A, link: "L1", state: "connected", mobile: "201000000001", qr: null });
  assert.ok(w.changes() >= 4);
  // Asked for the same again, it leaves the connection alone.
  await w.phones.apply([{ id: A, want: "run", link: "L1" }]);
  assert.equal(w.sockets.length, 3);
});

test("a lost connection comes back by itself; logged out from the phone, only a new link does", async () => {
  const w = await linked();
  w.last().close(428);
  assert.equal(state(w).state, "offline");
  await w.pass(2_100);
  assert.equal(w.sockets.length, 2);
  w.sockets[0].open(); // the old connection has no say any more
  assert.equal(state(w).state, "offline");
  w.last().open();
  assert.equal(state(w).state, "connected");
  for (const code of [401, 403]) {
    const x = await linked();
    x.last().close(code);
    assert.equal(state(x).state, "unlinked");
    assert.equal(x.kept.size, 0);
    await x.pass(120_000);
    assert.equal(x.sockets.length, 1);
  }
});

test("an app that is too old for WhatsApp asks for the current version", async () => {
  const w = world();
  await w.phones.apply([{ id: A, want: "link", link: "L1" }]);
  assert.equal(w.last().config.version, undefined);
  w.last().close(405);
  await w.pass(5_000);
  assert.deepEqual(w.last().config.version, [2, 3000, 9]);
});

test("off, removed or linked anew: logs out of WhatsApp and erases the login", async () => {
  for (const list of [[], [{ id: A, want: "off", link: "L1" }]]) {
    const w = await linked();
    await w.phones.apply(list);
    assert.ok(w.last().loggedOut && w.last().ended);
    assert.equal(w.kept.size, 0);
    assert.deepEqual(w.phones.report(), []);
  }
  const w = await linked();
  await w.phones.apply([{ id: A, want: "link", link: "L2" }]);
  assert.ok(w.sockets[0].loggedOut);
  assert.deepEqual(state(w), { id: A, link: "L2", state: "linking", mobile: null, qr: null });
  // One left from an earlier run and no longer wanted.
  w.kept.set(B, { link: "x", creds: {} });
  await w.phones.apply([{ id: A, want: "link", link: "L2" }]);
  assert.deepEqual([...w.kept.keys()], [A]);
});

test("a linked phone whose login isn't on this computer says so instead of showing a code nobody asked for", async () => {
  const w = world();
  await w.phones.apply([{ id: A, want: "run", link: "L1" }]);
  assert.equal(state(w).state, "unlinked");
  assert.equal(w.sockets.length, 0);
  w.kept.set(B, { link: "L1", creds: { me: { id: "201000000009:1@s.whatsapp.net" } } });
  await w.phones.apply([{ id: A, want: "run", link: "L1" }, { id: B, want: "run", link: "L1" }]);
  assert.deepEqual([state(w, B).state, state(w, B).mobile], ["offline", "201000000009"]);
  assert.equal(w.sockets.length, 1);
});

test("one phone's disk trouble doesn't hold up the others, and is tried again", async () => {
  const w = world();
  const open = w.kept.set.bind(w.kept);
  let bad = true;
  w.kept.set = (id, v) => {
    if (id === A && bad) throw new Error("the disk is full");
    return open(id, v);
  };
  const list = [{ id: A, want: "link", link: "L1" }, { id: B, want: "link", link: "L1" }];
  await w.phones.apply(list);
  assert.deepEqual(w.phones.report().map((p) => p.id), [B]);
  bad = false;
  await w.phones.apply(list);
  assert.equal(w.phones.report().length, 2);
});

test("sent means WhatsApp answered that it took it; refused and restricted are told apart", async () => {
  const w = await linked();
  const answers = [[undefined, "sent"], ["463", "failed"], ["777", "restricted"]];
  for (const [error, outcome] of answers) {
    const p = w.phones.send(A, "01012345678", text);
    await turn();
    w.last().ack(undefined, "some other message");
    w.last().ack(error);
    assert.equal((await p).outcome, outcome);
  }
  assert.deepEqual(w.last().lookups, ["201012345678"]); // looked up once for the same number
  assert.deepEqual(w.last().sent[0].content, { text: "Hi", linkPreview: null });
  assert.equal(w.last().sent[0].jid, "201012345678@s.whatsapp.net");
});

test("an answer that comes before the hand-over returns counts", async () => {
  const w = await linked();
  w.last().relay = async () => w.last().ack();
  assert.equal((await w.phones.send(A, "01012345678", text)).outcome, "sent");
});

test("no answer is unsure; one that shows up as delivered over a new connection was sent", async () => {
  const w = await linked();
  let p = w.phones.send(A, "01012345678", text);
  await w.pass(ANSWER_MS + 10);
  assert.equal((await p).outcome, "unsure");

  p = w.phones.send(A, "01012345678", text);
  await turn();
  const { messageId } = w.last().sent.at(-1);
  w.last().close(428);
  await w.pass(2_100);
  w.last().open();
  w.last().ev.emit("messages.update", [{ key: { id: messageId, fromMe: true }, update: { status: 3 } }]);
  assert.equal((await p).outcome, "sent");

  // Failed while it was being handed over: it may have gone.
  w.last().relay = async () => {
    throw new Error("connection closed");
  };
  p = w.phones.send(A, "01012345678", text);
  await w.pass(ANSWER_MS + 10);
  assert.deepEqual(await p, { outcome: "unsure", error: "connection closed" });
});

test("what never reached WhatsApp is not sent, and can't slip out later", async () => {
  const w = await linked();
  assert.equal((await w.phones.send(B, "01012345678", text)).outcome, "notSent");
  w.last().onWhatsApp = async () => {
    throw new Error("timed out");
  };
  assert.equal((await w.phones.send(A, "01012345678", text)).outcome, "notSent");
  w.last().onWhatsApp = () => new Promise(() => {});
  let p = w.phones.send(A, "01012345678", text);
  await w.pass(LOOKUP_MS + 10);
  assert.equal((await p).outcome, "notSent");

  // An upload that hangs is given up; when it finishes after all, its message is stopped.
  const first = w.last();
  first.onWhatsApp = async (n) => [{ jid: `${n}@s.whatsapp.net`, exists: true }];
  let finish;
  first.before = () => new Promise((resolve) => (finish = resolve));
  p = w.phones.send(A, "01012345678", { kind: "image", media: { url: "u", mimetype: "image/png", fileName: "a.png" }, caption: "Hi" });
  await w.pass(SEND_MS + 10);
  assert.equal((await p).outcome, "notSent");
  finish();
  await turn();
  assert.equal(first.sent.length, 0);
  assert.ok(first.ended);
  assert.equal(state(w).state, "offline");
  w.last().open();
  assert.equal(state(w).state, "connected");
});

test("a number without WhatsApp, a file that is gone and one that can't be fetched now", async () => {
  const w = await linked();
  w.last().onWhatsApp = async () => [];
  assert.equal((await w.phones.send(A, "01012345678", text)).outcome, "noWhatsApp");
  const image = { kind: "image", media: { url: "u", mimetype: "image/png", fileName: "a.png" } };
  w.files.u = { gone: true, error: "404" };
  assert.equal((await w.phones.send(A, "01012345678", image)).outcome, "fileFailed");
  w.files.u = { error: "offline" };
  assert.equal((await w.phones.send(A, "01012345678", image)).outcome, "notSent");
  assert.equal(w.last().sent.length, 0);
});

test("pictures, videos and files are sent as such, the caption only where there is one", async () => {
  const w = await linked();
  w.last().relay = async () => w.last().ack();
  const media = { url: "u", mimetype: "m/t", fileName: "a.b" };
  await w.phones.send(A, "01012345678", { kind: "image", media, caption: "Hi" });
  await w.phones.send(A, "01012345678", { kind: "video", media });
  await w.phones.send(A, "01012345678", { kind: "document", media });
  assert.deepEqual(w.last().sent.map((s) => s.content), [
    { image: { url: "/files/u" }, mimetype: "m/t", caption: "Hi", jpegThumbnail: "c21hbGw=", width: 10, height: 5 },
    // The caption is named though there is none: the library's upload cache keeps the last one otherwise.
    { video: { url: "/files/u" }, mimetype: "m/t", caption: undefined, jpegThumbnail: null },
    { document: { url: "/files/u" }, mimetype: "m/t", fileName: "a.b", caption: undefined },
  ]);
});

test("with the real library: one upload per file, and never the caption of the message before", async () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const { generateWAMessage } = await import("baileys");
  const file = path.join(os.tmpdir(), `saqr-upload-${process.pid}`);
  fs.writeFileSync(file, "picture");
  const w = await linked();
  w.last().relay = async () => w.last().ack();
  w.files.u = { path: file };
  const media = { url: "u", mimetype: "image/png", fileName: "a.png" };
  for (const caption of ["Hi Mona", undefined, "Hi Ali"]) await w.phones.send(A, "01012345678", { kind: "image", media, caption });
  let uploads = 0;
  const captions = [];
  for (const { jid, content } of w.last().sent) {
    const m = await generateWAMessage(jid, { ...content }, {
      userJid: "201000000001@s.whatsapp.net",
      mediaCache: w.last().config.mediaCache,
      upload: async () => (uploads++, { mediaUrl: "https://mmg.whatsapp.net/x", directPath: "/x" }),
    });
    captions.push(m.message.imageMessage.caption || null);
  }
  fs.rmSync(file);
  assert.deepEqual(captions, ["Hi Mona", null, "Hi Ali"]);
  assert.equal(uploads, 1);
});

test("nobody's incoming messages are listened to, and the phone's own notifications stay on", async () => {
  const w = await linked();
  const { config, ev } = w.last();
  assert.equal(ev.listenerCount("messages.upsert"), 0);
  assert.equal(config.markOnlineOnConnect, false);
  assert.equal(config.shouldSyncHistoryMessage(), false);
  assert.equal(config.shouldIgnoreJid("1@g.us"), true);
  assert.equal(config.shouldIgnoreJid("201012345678@s.whatsapp.net"), false);
});

test("closing the app keeps the logins and stops reconnecting", async () => {
  const w = await linked();
  w.phones.close();
  assert.ok(w.last().ended && !w.last().loggedOut);
  await w.pass(120_000);
  assert.equal(w.sockets.length, 1);
  assert.equal(w.kept.size, 1);
});
