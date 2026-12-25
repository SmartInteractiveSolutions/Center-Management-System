"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { ensureDir, replaceFile } = require("./files");

const PHONE_ID = /^[0-9a-f-]{36}$/i;

/**
 * The phones' WhatsApp logins, each in its own folder, encrypted with `key` (32 bytes): whoever
 * copies the folder can't open them, and file names don't show the numbers written to.
 */
function createLogins({ dir, key, baileys }) {
  const { BufferJSON, initAuthCreds, proto } = baileys;

  const folder = (id) => {
    if (!PHONE_ID.test(id)) throw new Error("not a phone id");
    return path.join(dir, id);
  };

  function read(file) {
    try {
      const raw = fs.readFileSync(file);
      const cipher = crypto.createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
      cipher.setAuthTag(raw.subarray(12, 28));
      const text = Buffer.concat([cipher.update(raw.subarray(28)), cipher.final()]).toString("utf8");
      return JSON.parse(text, BufferJSON.reviver);
    } catch {
      // Missing, or damaged by a power cut: WhatsApp's own protocol sets a lost key up again.
      return null;
    }
  }

  function write(file, value, options) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const body = Buffer.concat([cipher.update(JSON.stringify(value, BufferJSON.replacer), "utf8"), cipher.final()]);
    replaceFile(file, Buffer.concat([iv, cipher.getAuthTag(), body]), options);
  }

  /** The link this computer holds a login for, or null. */
  const linkOf = (id) => read(path.join(folder(id), "login"))?.link ?? null;

  /** Opens the login kept for this link, or starts a new one (and drops an older link's). */
  function open(id, link) {
    const home = folder(id);
    const file = path.join(home, "login");
    let kept = read(file);
    if (!kept || kept.link !== link) {
      erase(id);
      kept = { link, creds: initAuthCreds() };
    }
    ensureDir(home);
    const { creds } = kept;
    const nameOf = (type, keyId) => path.join(home, crypto.createHash("sha256").update(`${type}:${keyId}`).digest("hex").slice(0, 40));
    const save = () => write(file, { link, creds }, { flush: true });
    save();
    return {
      creds,
      save,
      keys: {
        get: async (type, ids) => {
          const found = {};
          for (const keyId of ids) {
            let value = read(nameOf(type, keyId));
            if (value === null) continue;
            if (type === "app-state-sync-key") value = proto.Message.AppStateSyncKeyData.fromObject(value);
            found[keyId] = value;
          }
          return found;
        },
        set: async (data) => {
          for (const [type, values] of Object.entries(data)) {
            for (const [keyId, value] of Object.entries(values)) {
              const target = nameOf(type, keyId);
              if (value === null || value === undefined) fs.rmSync(target, { force: true });
              else write(target, value);
            }
          }
        },
      },
    };
  }

  function erase(id) {
    fs.rmSync(folder(id), { recursive: true, force: true, maxRetries: 3 });
  }

  function ids() {
    try {
      return fs.readdirSync(dir).filter((name) => PHONE_ID.test(name));
    } catch {
      return [];
    }
  }

  return { open, erase, ids, linkOf };
}

module.exports = { createLogins };
