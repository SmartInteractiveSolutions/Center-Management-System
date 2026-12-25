/**
 * How a campaign's number is shown: its stored status, except that a `failed` one whose message may
 * have arrived (see `UNCLEAR_STARTS`) is `unconfirmed`. `failed` is then only what WhatsApp refused.
 * In the order the pages show them.
 */
export const SHOWN_STATUSES = ["pending", "sending", "queued", "sent", "unconfirmed", "failed", "skipped"] as const;

export type ShownStatus = (typeof SHOWN_STATUSES)[number];

/** The ones worth showing of a campaign: `queued` is only from the service used before. */
export const statusesOf = (counts: Record<ShownStatus, number>): ShownStatus[] =>
  SHOWN_STATUSES.filter((s) => s !== "queued" || counts.queued > 0);
