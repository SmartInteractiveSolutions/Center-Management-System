"use client";

import { ThemeProvider as NextThemesProvider } from "next-themes";
import type { ComponentProps } from "react";

/**
 * next-themes renders an inline script; React warns when a client component renders a
 * `<script>` that would run. Per Next's guidance the type is `text/javascript` on the
 * server (so it executes before first paint) and `text/plain` on the client (inert).
 */
export function ThemeProvider(props: ComponentProps<typeof NextThemesProvider>) {
  return (
    <NextThemesProvider
      {...props}
      scriptProps={{
        type: typeof window === "undefined" ? "text/javascript" : "text/plain",
        suppressHydrationWarning: true,
      }}
    />
  );
}
