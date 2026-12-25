"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { ensureDir, replaceFile } = require("./files");

/** The server gives up on a job it hears nothing of for 15 minutes; then nothing old is left to name. */
const LOST_MS = 20 * 60 * 1000;

/**
 * The jobs this computer has in hand, on disk. A message is written down before it is sent, so
 * after a crash or a power cut the app knows which may have gone and never sends one twice.
 * Every write reaches the disk before it returns, or throws.
 */
class Journal {
  constructor(filePath) {
    this.filePath = filePath;
    /** claim -> { claim, taken, inFlight, result: null | { outcome, taken, error } } */
    this.entries = new Map();
    /** Until when `busy` isn't known: the file was there but can't be read, so what it held may have gone. */
    this.lostUntil = 0;
    let raw = null;
    try {
      raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
      if (!Array.isArray(raw)) throw new Error("not a journal");
    } catch (err) {
      if (err.code !== "ENOENT") this.lostUntil = Date.now() + LOST_MS;
    }
    for (const e of Array.isArray(raw) ? raw : []) {
      if (!e || typeof e.claim !== "string") continue;
      const taken = Number.isInteger(e.taken) ? e.taken : 0;
      // Cut off mid-way: the message being sent may have gone; one not started did not.
      const result = e.result || { outcome: e.inFlight ? "unsure" : "notSent", taken, error: "the app was closed" };
      this.entries.set(e.claim, { claim: e.claim, taken, inFlight: false, result });
    }
  }

  save() {
    ensureDir(path.dirname(this.filePath));
    replaceFile(this.filePath, JSON.stringify([...this.entries.values()]), { flush: true });
  }

  /** Writes the new jobs down. When that fails none is taken: the server hands them out again. */
  add(claims) {
    const fresh = claims.filter((c) => !this.entries.has(c));
    for (const claim of fresh) this.entries.set(claim, { claim, taken: 0, inFlight: false, result: null });
    try {
      this.save();
    } catch (err) {
      for (const claim of fresh) this.entries.delete(claim);
      throw err;
    }
    return fresh;
  }

  /** Right before a message goes. Throws when it can't be written down: then it must not go. */
  sending(claim) {
    const e = this.entries.get(claim);
    e.inFlight = true;
    try {
      this.save();
    } catch (err) {
      e.inFlight = false;
      throw err;
    }
  }

  took(claim) {
    const e = this.entries.get(claim);
    e.taken += 1;
    e.inFlight = false;
    this.trySave();
  }

  finish(claim, outcome, error) {
    const e = this.entries.get(claim);
    e.inFlight = false;
    e.result = { outcome, taken: e.taken, error: error ? String(error).slice(0, 300) : null };
    this.trySave();
  }

  /** The server has these results. */
  drop(claims) {
    if (claims.length === 0) return;
    for (const claim of claims) this.entries.delete(claim);
    this.trySave();
  }

  /** What memory holds is right even when the disk refuses it; the next write tries again. */
  trySave() {
    try {
      this.save();
    } catch {
      // Told again after a restart, a result changes nothing on the server.
    }
  }

  results() {
    return [...this.entries.values()].flatMap((e) => (e.result ? [{ claim: e.claim, ...e.result }] : []));
  }

  /** The jobs still in hand; undefined when that isn't known, and the server then takes none back. */
  busy() {
    if (Date.now() < this.lostUntil) return undefined;
    return [...this.entries.values()].flatMap((e) => (e.result ? [] : [e.claim]));
  }

  clear() {
    this.entries.clear();
    this.trySave();
  }
}

module.exports = { Journal };
