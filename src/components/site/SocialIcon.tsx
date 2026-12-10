import { useId } from "react";

/** The kinds of link the centre can show. Spelled out here: components under `site/` import nothing from `@/server` or `@/db`. */
export type SocialIconKind = "whatsapp" | "tiktok" | "facebook" | "instagram" | "youtube" | "website";

/**
 * A small inline SVG for a link's kind, in its brand colour: WhatsApp green, TikTok black,
 * Facebook blue, Instagram's gradient, YouTube red and a globe for a website. Decorative
 * (`aria-hidden`): the button's label names the link.
 */
export function SocialIcon({ kind, className }: { kind: SocialIconKind; className?: string }) {
  const gradientId = useId();
  const common = {
    viewBox: "0 0 24 24",
    width: 24,
    height: 24,
    "aria-hidden": true,
    focusable: false,
    className,
  } as const;

  switch (kind) {
    case "whatsapp":
      return (
        <svg {...common} data-kind="whatsapp">
          <circle cx="12" cy="12" r="12" fill="#25D366" />
          <path
            d="M12 5.5a6.5 6.5 0 0 0-5.6 9.8l-.9 3.2 3.3-.9A6.5 6.5 0 1 0 12 5.5z"
            fill="none"
            stroke="#fff"
            strokeWidth="1.4"
            strokeLinejoin="round"
          />
          <path
            d="M9.6 9c.2-.4.5-.4.7-.3l.7 1.4c.1.2 0 .4-.1.6l-.4.4c.5 1 1.3 1.8 2.4 2.3l.4-.5c.2-.2.4-.2.6-.1l1.4.7c.2.1.2.4 0 .8-.4.9-1.4 1.1-2.3.8-2.3-.8-3.9-2.5-4.5-4.4-.1-.5.5-1.4 1.1-1.7z"
            fill="#fff"
          />
        </svg>
      );
    case "tiktok":
      return (
        <svg {...common} data-kind="tiktok">
          <path
            d="M16.5 3h-2.8v12.3a2.6 2.6 0 1 1-2.6-2.6c.3 0 .5 0 .8.1V9.9a5.4 5.4 0 1 0 4.6 5.4V9.4c1.1.8 2.4 1.2 3.7 1.2V7.8c-2 0-3.7-1.7-3.7-4.8z"
            fill="#000"
          />
        </svg>
      );
    case "facebook":
      return (
        <svg {...common} data-kind="facebook">
          <circle cx="12" cy="12" r="12" fill="#1877F2" />
          <path
            d="M13.2 20v-6.6h2.2l.4-2.7h-2.6V9.1c0-.8.2-1.3 1.3-1.3h1.4V5.4c-.2 0-1.1-.1-2-.1-2 0-3.4 1.2-3.4 3.5v1.9H8.2v2.7h2.3V20z"
            fill="#fff"
          />
        </svg>
      );
    case "instagram":
      return (
        <svg {...common} data-kind="instagram">
          <defs>
            <linearGradient id={gradientId} x1="0" y1="1" x2="1" y2="0">
              <stop offset="0" stopColor="#FEDA75" />
              <stop offset="0.35" stopColor="#FA7E1E" />
              <stop offset="0.65" stopColor="#D62976" />
              <stop offset="1" stopColor="#4F5BD5" />
            </linearGradient>
          </defs>
          <rect width="24" height="24" rx="6.5" fill={`url(#${gradientId})`} />
          <rect x="5.5" y="5.5" width="13" height="13" rx="4" fill="none" stroke="#fff" strokeWidth="1.5" />
          <circle cx="12" cy="12" r="3.1" fill="none" stroke="#fff" strokeWidth="1.5" />
          <circle cx="16.2" cy="7.8" r="1" fill="#fff" />
        </svg>
      );
    case "youtube":
      return (
        <svg {...common} data-kind="youtube">
          <rect x="0" y="4.5" width="24" height="15" rx="4.5" fill="#FF0000" />
          <path d="M9.8 8.9v6.2l5.4-3.1z" fill="#fff" />
        </svg>
      );
    case "website":
      return (
        <svg {...common} data-kind="website">
          <g fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
            <circle cx="12" cy="12" r="9.5" />
            <ellipse cx="12" cy="12" rx="4" ry="9.5" />
            <path d="M2.5 12h19M4 7.5h16M4 16.5h16" />
          </g>
        </svg>
      );
  }
}
