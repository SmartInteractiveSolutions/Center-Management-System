import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Safari only lets an AudioContext start inside a user gesture (spec 2026-12-14-attendance-design
// §5.5). The take screen unlocks audio on the first keydown or pointerdown, synchronously in the
// event, not after the scan's round trip.

const made: FakeAudioContext[] = [];

class FakeAudioContext {
  state: "suspended" | "running" = "suspended";
  currentTime = 0;
  destination = {};
  resume = vi.fn(() => {
    this.state = "running";
    return Promise.resolve();
  });
  constructor() {
    made.push(this);
  }
}

async function load() {
  vi.resetModules();
  return import("@/lib/attendance/sounds");
}

beforeEach(() => {
  made.length = 0;
  vi.stubGlobal("window", { AudioContext: FakeAudioContext });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("unlockOnGesture", () => {
  it("creates and resumes the audio context inside the first pointerdown", async () => {
    const { unlockOnGesture } = await load();
    const target = new EventTarget();
    unlockOnGesture(target);
    expect(made).toHaveLength(0);
    target.dispatchEvent(new Event("pointerdown"));
    expect(made).toHaveLength(1);
    expect(made[0].resume).toHaveBeenCalledTimes(1);
    expect(made[0].state).toBe("running");
  });

  it("a keydown unlocks too (the desk scanner types)", async () => {
    const { unlockOnGesture } = await load();
    const target = new EventTarget();
    unlockOnGesture(target);
    target.dispatchEvent(new Event("keydown"));
    expect(made).toHaveLength(1);
    expect(made[0].resume).toHaveBeenCalledTimes(1);
  });

  it("a touch-only iPad unlocks on pointerup or touchend (a touch pointerdown is no activation in WebKit)", async () => {
    for (const type of ["pointerup", "touchend"]) {
      made.length = 0;
      const { unlockOnGesture } = await load();
      const target = new EventTarget();
      unlockOnGesture(target);
      target.dispatchEvent(new Event(type));
      expect(made, type).toHaveLength(1);
      expect(made[0].resume, type).toHaveBeenCalledTimes(1);
    }
  });

  it("keeps one context; a running one is not resumed again; a suspended one is", async () => {
    const { unlockOnGesture } = await load();
    const target = new EventTarget();
    unlockOnGesture(target);
    target.dispatchEvent(new Event("pointerdown"));
    target.dispatchEvent(new Event("keydown"));
    expect(made).toHaveLength(1);
    expect(made[0].resume).toHaveBeenCalledTimes(1);
    made[0].state = "suspended"; // Safari suspends it again (another tab took the audio)
    target.dispatchEvent(new Event("keydown"));
    expect(made[0].resume).toHaveBeenCalledTimes(2);
  });

  it("the returned function stops listening", async () => {
    const { unlockOnGesture } = await load();
    const target = new EventTarget();
    const stop = unlockOnGesture(target);
    stop();
    for (const type of ["keydown", "pointerdown", "pointerup", "touchend"]) target.dispatchEvent(new Event(type));
    expect(made).toHaveLength(0);
  });

  it("does nothing where Web Audio isn't available", async () => {
    vi.stubGlobal("window", {});
    const { unlockOnGesture, unlockAudio } = await load();
    const target = new EventTarget();
    unlockOnGesture(target);
    expect(() => target.dispatchEvent(new Event("pointerdown"))).not.toThrow();
    expect(() => unlockAudio()).not.toThrow();
  });
});
