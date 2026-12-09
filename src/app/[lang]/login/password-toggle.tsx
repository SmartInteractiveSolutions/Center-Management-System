"use client";

/**
 * The eye button that shows or hides the password. Its label is fixed ("Show password")
 * and the state is carried by `aria-pressed` alone, so a screen reader announces
 * "Show password, pressed" rather than a changing label plus a pressed state.
 */
export function PasswordToggle({
  shown,
  label,
  onToggle,
}: {
  shown: boolean;
  label: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={shown}
      aria-label={label}
      aria-controls="password"
      onClick={onToggle}
      className="group absolute end-0 top-2 grid size-10 place-items-center rounded-[10px] text-[#7A6450] outline-none transition-colors hover:bg-brown-500/8 focus-visible:ring-3 focus-visible:ring-ring/60 dark:text-cream/70 dark:hover:bg-cream/6"
    >
      {/* The eye never flips with the page direction. */}
      <svg
        aria-hidden
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        className="size-[22px]"
      >
        <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
        <circle cx="12" cy="12" r="3" />
        <path
          d="M4 4l16 16"
          className="[stroke-dasharray:24] [stroke-dashoffset:0] transition-[stroke-dashoffset] duration-300 group-aria-pressed:[stroke-dashoffset:24] motion-reduce:transition-none"
        />
      </svg>
    </button>
  );
}
