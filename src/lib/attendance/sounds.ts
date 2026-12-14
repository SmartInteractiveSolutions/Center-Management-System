// Feedback tones at the take screen (spec 2026-12-14-attendance-design §5.5): made in the
// browser with Web Audio, no audio files. `ok` is a rising beep (present, late), `notice` a
// double beep (already marked, guests, not in this group), `error` a low buzz (refusals).

export type ToneKind = "ok" | "notice" | "error";

type AudioContextCtor = new () => AudioContext;

let context: AudioContext | null = null;

/**
 * The page's one audio context, made on first use and resumed if suspended. Safari starts it
 * only inside a user gesture, so the take screen calls `unlockAudio` from its first keydown or
 * pointerdown (`unlockOnGesture`); a tone after a scan's round trip is no longer in the gesture.
 */
function audio(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!context) {
    const Ctor =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: AudioContextCtor }).webkitAudioContext;
    if (!Ctor) return null;
    context = new Ctor();
  }
  if (context.state === "suspended") void context.resume().catch(() => undefined);
  return context;
}

/** Creates or resumes the audio context; call it inside a user gesture. Never throws. */
export function unlockAudio(): void {
  try {
    audio();
  } catch {
    // Sound is a nicety.
  }
}

// A touch `pointerdown` is not a user activation in WebKit: a touch-only iPad unlocks on the
// `pointerup` / `touchend` that ends the tap.
const GESTURES = ["keydown", "pointerdown", "pointerup", "touchend"] as const;

/**
 * Unlocks audio on every keydown, pointerdown, pointerup and touchend on `target` (capture
 * phase), synchronously in the event, so Safari counts it as the gesture. A running context is left alone; one Safari
 * suspended again is resumed by the next gesture. Returns the function that stops listening.
 */
export function unlockOnGesture(target: EventTarget): () => void {
  const onGesture = () => unlockAudio();
  // The options object, not `true`: Node's EventTarget ignores a boolean on remove.
  const options = { capture: true };
  for (const type of GESTURES) target.addEventListener(type, onGesture, options);
  return () => {
    for (const type of GESTURES) target.removeEventListener(type, onGesture, options);
  };
}

/** One tone from `at` (seconds, context time), sliding from `from` to `to` Hz. */
function tone(
  ac: AudioContext,
  at: number,
  seconds: number,
  from: number,
  to: number,
  type: OscillatorType,
  volume: number,
): void {
  const osc = ac.createOscillator();
  const gain = ac.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(from, at);
  if (to !== from) osc.frequency.linearRampToValueAtTime(to, at + seconds);
  // A short attack and release, so the tone never clicks.
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(volume, at + 0.01);
  gain.gain.setValueAtTime(volume, at + seconds - 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + seconds);
  osc.connect(gain).connect(ac.destination);
  osc.start(at);
  osc.stop(at + seconds + 0.01);
}

/** Plays a feedback tone; silently does nothing where Web Audio isn't available. */
export function playTone(kind: ToneKind): void {
  try {
    const ac = audio();
    if (!ac) return;
    const t = ac.currentTime + 0.01;
    switch (kind) {
      case "ok":
        tone(ac, t, 0.16, 660, 990, "sine", 0.25);
        break;
      case "notice":
        tone(ac, t, 0.09, 880, 880, "sine", 0.22);
        tone(ac, t + 0.15, 0.09, 880, 880, "sine", 0.22);
        break;
      case "error":
        tone(ac, t, 0.38, 140, 120, "sawtooth", 0.12);
        break;
    }
  } catch {
    // Sound is a nicety: never let it break a scan.
  }
}
