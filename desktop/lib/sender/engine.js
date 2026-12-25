"use strict";

/** Between the messages of one number (a text and its other files). */
const PART_GAP_MS = 3_000;
const RETRY_MS = [5_000, 15_000, 30_000, 60_000];
const MAX_WAIT_MS = 30 * 60 * 1000;
/** Changes that come together (several phones connecting) go in one check-in. */
const SETTLE_MS = 300;

const realTimers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (t) => clearTimeout(t),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/**
 * Keeps the phones as the server wants them and sends what it hands out, one number at a time per
 * phone. The server decides who, when and how fast; this only does as told and reports back.
 *
 * - `sync(body)` posts a check-in and resolves to `{ answer }`, `{ removed: true }`, or
 *   `{ stale: turn }` when the server has taken in a later one; it throws when there was no answer,
 *   and by then an answer to it is no longer listened for.
 * - `phones` connects the numbers: `apply(list)`, `report()` and `send(phoneId, mobile, part)`,
 *   which resolves to `{ outcome, error? }` where `sent` means WhatsApp took it.
 */
function createEngine({ sync, phones, journal, version, onRemoved = () => {}, onStatus = () => {}, timers = realTimers, now = Date.now }) {
  let stopped = false;
  let syncing = false;
  let again = false;
  let failures = 0;
  let timer = null;
  /** Each check-in's number, above every one before it, also those of an earlier run. */
  let turn = 0;
  const nextTurn = () => (turn = Math.max(turn + 1, now()));
  /** phoneId -> claim, while its number is being sent. */
  const active = new Map();
  const running = new Set();

  function schedule(ms) {
    if (stopped) return;
    timers.clear(timer);
    timer = timers.set(() => void check(), Math.min(ms, MAX_WAIT_MS));
  }

  /** Checks in now, or straight after the check-in under way. */
  function wake() {
    if (stopped) return;
    if (syncing) again = true;
    else schedule(SETTLE_MS);
  }

  async function check() {
    if (stopped || syncing) return;
    syncing = true;
    again = false;
    timers.clear(timer);
    let next = MAX_WAIT_MS;
    try {
      const results = journal.results();
      const body = {
        version,
        turn: nextTurn(),
        phones: phones.report().map((p) => ({ ...p, ready: p.state === "connected" && !active.has(p.id) })),
        results,
        busy: journal.busy(),
      };
      const reply = await sync(body);
      if (stopped) return;
      failures = 0;
      if (reply.removed) {
        await stop();
        journal.clear();
        await phones.apply([]);
        onRemoved();
        return;
      }
      if (reply.stale) {
        // This computer's clock was set back: carry on above the number the server has.
        turn = Math.max(turn, reply.stale);
        next = SETTLE_MS;
        return;
      }
      const { answer } = reply;
      journal.drop(results.map((r) => r.claim));
      await phones.apply(answer.phones);
      take(answer.jobs);
      next = answer.nextMs;
      onStatus({ online: true, sending: active.size > 0, nextMs: next });
    } catch {
      next = RETRY_MS[Math.min(failures, RETRY_MS.length - 1)];
      failures += 1;
      onStatus({ online: false, sending: active.size > 0, nextMs: next });
    } finally {
      syncing = false;
      if (!stopped) schedule(again && failures === 0 ? SETTLE_MS : next);
    }
  }

  function take(jobs) {
    if (jobs.length === 0) return;
    // Not written down, not taken: the next check-in doesn't name them and the server hands them out again.
    const fresh = new Set(journal.add(jobs.map((j) => j.claim)));
    for (const job of jobs) {
      if (!fresh.has(job.claim)) continue;
      active.set(job.phoneId, job.claim);
      const work = run(job).finally(() => {
        running.delete(work);
        if (active.get(job.phoneId) === job.claim) active.delete(job.phoneId);
        wake();
      });
      running.add(work);
    }
  }

  async function run(job) {
    for (let i = 0; i < job.parts.length; i++) {
      if (i > 0) await timers.sleep(PART_GAP_MS);
      if (stopped) return journal.finish(job.claim, "notSent", "the app was closed");
      try {
        journal.sending(job.claim);
      } catch {
        return journal.finish(job.claim, "notSent", "this computer's disk refused a write");
      }
      let r;
      try {
        r = await phones.send(job.phoneId, job.mobile, job.parts[i]);
      } catch (err) {
        // The phones side answers for every case it knows; anything else may have gone.
        r = { outcome: "unsure", error: err && err.message };
      }
      if (r.outcome !== "sent") return journal.finish(job.claim, r.outcome, r.error);
      journal.took(job.claim);
    }
    journal.finish(job.claim, "sent");
  }

  /** After `stop`: a last word to the server about what was finished, taking nothing new. */
  async function tell() {
    const results = journal.results();
    if (results.length === 0) return;
    const phonesNow = phones.report().map((p) => ({ ...p, ready: false }));
    const reply = await sync({ version, turn: nextTurn(), phones: phonesNow, results, busy: journal.busy() });
    if (reply.answer) journal.drop(results.map((r) => r.claim));
  }

  /** Stops checking in and lets the message being sent finish. */
  async function stop() {
    stopped = true;
    timers.clear(timer);
    await Promise.allSettled([...running]);
  }

  return { start: () => schedule(0), wake, stop, tell, check };
}

module.exports = { createEngine, PART_GAP_MS };
