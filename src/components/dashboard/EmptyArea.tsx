import type { ReactNode } from "react";

/** One dashboard area with nothing to show yet: a title, an icon and an honest sentence. */
export function EmptyArea({
  id,
  title,
  body,
  icon,
  children,
}: {
  id: string;
  title: string;
  /** The honest sentence; omitted when `children` carry real content. */
  body?: string;
  icon: ReactNode;
  children?: ReactNode;
}) {
  const titleId = `${id}-title`;
  return (
    <section
      aria-labelledby={titleId}
      className="flex flex-col gap-4 rounded-3xl border border-brown-800/10 bg-white p-5 shadow-sm md:p-6 dark:border-sidebar-border dark:bg-card"
    >
      <div className="flex items-center gap-3">
        <span
          aria-hidden
          className="flex size-10 shrink-0 items-center justify-center rounded-2xl bg-brand-100 text-brand-900 dark:bg-brand-500/15 dark:text-brand-300"
        >
          {icon}
        </span>
        <h2 id={titleId} className="text-lg font-bold text-espresso dark:text-foreground">
          {title}
        </h2>
      </div>
      {body ? (
        <p className="text-base leading-relaxed text-brown-800 dark:text-muted-foreground">{body}</p>
      ) : null}
      {children}
    </section>
  );
}
