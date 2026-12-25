"use strict";

// Runs in a process of its own (`utilityProcess`), so a fault here never touches the window.
const path = require("node:path");
const { createEngine } = require("./engine");
const { ensureDir } = require("./files");
const { Journal } = require("./journal");
const { createLogins } = require("./logins");
const { createMedia } = require("./media");
const { createPhones } = require("./phones");
const { createSite, watchSignal } = require("./site");

const port = process.parentPort;
const post = (message) => port.postMessage(message);
let running = null;
/** Pictures being made small by the main process, which can. */
const thumbnails = new Map();
let thumbnailId = 0;

function thumbnail(file) {
  return new Promise((resolve) => {
    const id = ++thumbnailId;
    const timer = setTimeout(() => answer(null), 10_000);
    const answer = (value) => {
      clearTimeout(timer);
      thumbnails.delete(id);
      resolve(value);
    };
    thumbnails.set(id, answer);
    post({ type: "thumbnail", id, file });
  });
}

async function start({ url, token, key, dir, version }) {
  const baileys = await import("baileys");
  ensureDir(dir);
  const site = createSite({ url, token });
  const journal = new Journal(path.join(dir, "journal.json"));
  const media = createMedia({ dir: path.join(dir, "files") });
  media.sweep();
  let engine = null;
  const phones = createPhones({
    baileys,
    logins: createLogins({ dir: path.join(dir, "phones"), key: Buffer.from(key, "base64"), baileys }),
    media,
    thumbnail,
    onChange: () => engine?.wake(),
  });
  engine = createEngine({
    sync: site.sync,
    phones,
    journal,
    version,
    onStatus: (status) => post({ type: "status", ...status }),
    onRemoved: () => post({ type: "removed" }),
  });
  const stopWatching = watchSignal({ read: site.signal, onChange: engine.wake });
  const sweeping = setInterval(() => media.sweep(), 6 * 60 * 60 * 1000);
  running = {
    wake: engine.wake,
    async stop({ forget = false } = {}) {
      stopWatching();
      clearInterval(sweeping);
      await engine.stop();
      if (forget) {
        journal.clear();
        await phones.apply([]);
      } else {
        // What was just finished is told now rather than when the app next opens.
        await engine.tell().catch(() => {});
      }
      phones.close();
    },
  };
  engine.start();
}

port.on("message", ({ data }) => {
  if (data.type === "start") start(data).catch((err) => post({ type: "failed", error: String(err && err.stack) }));
  if (data.type === "wake") running?.wake();
  if (data.type === "thumbnail") thumbnails.get(data.id)?.(data.value);
  if (data.type === "stop") {
    Promise.resolve(running?.stop({ forget: data.forget }))
      .catch(() => {})
      .finally(() => post({ type: "stopped" }));
  }
});

// One phone's fault must not end the others' sending.
process.on("unhandledRejection", () => {});
