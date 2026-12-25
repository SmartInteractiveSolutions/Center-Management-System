import type { PhoneState, PhoneStopReason } from "@/db/schema";

/** What a phone's limits may be set to (the database checks the same), and what a new phone starts with. */
export const PHONE_LIMITS = {
  perDay: { min: 5, max: 1000, start: 100 },
  perMinute: { min: 1, max: 20, start: 4 },
} as const;

/** Minutes of the day a new phone sends in: 9:00 to 21:00. */
export const PHONE_HOURS = { from: 540, to: 1260 } as const;

export const PHONE_LABEL_MAX = 60;
export const SENDER_NAME_MAX = 60;

/** The QR code of a new link may be scanned for this long. */
export const LINK_MS = 5 * 60 * 1000;

/** A computer that is sending checks in at least this often; silent for longer, it is taken as off. */
export const SENDER_SILENT_MS = 6 * 60 * 1000;

/** Why a phone isn't sending right now, the first that applies; null when it can. */
export const PHONE_BLOCKS = ["unlinked", "stopped", "off", "dayLimit", "hours", "computerOff", "offline"] as const;
export type PhoneBlock = (typeof PHONE_BLOCKS)[number];

/** A phone as the campaign pages see it. */
export type CampaignPhone = {
  id: string;
  label: string;
  /** Digits with the country code; null before it is first linked. */
  mobile: string | null;
  block: PhoneBlock | null;
  stopReason: PhoneStopReason | null;
  sentToday: number;
  perDay: number;
  perMinute: number;
  fromMinute: number;
  toMinute: number;
};

export function phoneBlock(
  p: {
    state: PhoneState;
    enabled: boolean;
    stopReason: PhoneStopReason | null;
    perDay: number;
    fromMinute: number;
    toMinute: number;
    sentToday: number;
    seenAt: Date | null;
  },
  now: Date,
  minute: number,
): PhoneBlock | null {
  if (p.state === "unlinked" || p.state === "linking") return "unlinked";
  if (p.stopReason) return "stopped";
  if (!p.enabled) return "off";
  // The computer may rest while the day's limit or the hours hold the phone back, so these come first.
  if (p.sentToday >= p.perDay) return "dayLimit";
  if (minute < p.fromMinute || minute >= p.toMinute) return "hours";
  if (!p.seenAt || now.getTime() - p.seenAt.getTime() > SENDER_SILENT_MS) return "computerOff";
  if (p.state === "offline") return "offline";
  return null;
}

/**
 * How many messages these phones can send in a day, and how many days `numbers` numbers of
 * `parts` messages each take them at least. Phones that aren't linked, or are off, don't count.
 */
export function sendingEstimate(
  phones: Pick<CampaignPhone, "block" | "perDay" | "perMinute" | "fromMinute" | "toMinute">[],
  numbers: number,
  parts: number,
): { perDay: number; days: number } | null {
  let perDay = 0;
  let numbersADay = 0;
  for (const p of phones) {
    if (p.block === "unlinked" || p.block === "stopped" || p.block === "off") continue;
    const most = Math.min(p.perDay, (p.toMinute - p.fromMinute) * p.perMinute);
    perDay += most;
    // A number's messages all go on the same day.
    numbersADay += Math.floor(most / parts);
  }
  if (perDay === 0 || numbers === 0) return null;
  return { perDay, days: Math.max(1, Math.ceil(numbers / Math.max(1, numbersADay))) };
}

/** A phone's number for people to read: `+201012345678`, or null. */
export const shownNumber = (mobile: string | null) => (mobile ? `+${mobile}` : null);
