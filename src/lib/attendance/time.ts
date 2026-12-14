/** A scan more than this many minutes after the group's start is `late` (exactly 15:00 is still on time). */
export const LATE_AFTER_MINUTES = 15;
/** A group is "on now" from this many minutes before its start. */
export const ON_NOW_LEAD_MINUTES = 30;

/** Seconds since Cairo midnight of `now`. */
export function cairoSecondsOfDay(now: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Africa/Cairo",
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(now);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return get("hour") * 3600 + get("minute") * 60 + get("second");
}

/** `HH:MM` or `HH:MM:SS` as seconds since midnight. */
export function timeToSeconds(t: string): number {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(t.trim());
  if (!m) throw new Error(`bad time: ${t}`);
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] ?? 0);
}

/** `late` when the scan is more than 15 minutes after the start (Cairo time), else `present`. */
export function scanStatus(startTime: string, now: Date): "present" | "late" {
  return cairoSecondsOfDay(now) > timeToSeconds(startTime) + LATE_AFTER_MINUTES * 60 ? "late" : "present";
}

/** Whether `now` is in `[start − 30 min, end]`, inclusive, in Cairo time. */
export function isOnNow(g: { startTime: string; endTime: string }, now: Date): boolean {
  const s = cairoSecondsOfDay(now);
  return s >= timeToSeconds(g.startTime) - ON_NOW_LEAD_MINUTES * 60 && s <= timeToSeconds(g.endTime);
}
