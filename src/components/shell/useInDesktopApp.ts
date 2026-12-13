"use client";

import { useSyncExternalStore } from "react";
import { inDesktopApp } from "@/lib/desktop-app";

/** The preload sets `window.saqrDesktop` before the page runs and never changes it. */
const subscribe = () => () => {};
const onServer = () => false;

/**
 * Whether the page runs inside the desktop app. The server, and hydration, say no; the
 * browser's answer follows straight after, so the markup always matches what the server sent.
 */
export function useInDesktopApp(): boolean {
  return useSyncExternalStore(subscribe, inDesktopApp, onServer);
}
