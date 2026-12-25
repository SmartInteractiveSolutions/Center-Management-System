"use strict";

// Main window only. Exposes exactly `window.saqrDesktop = { version, print(options), sender }`.
const { contextBridge, ipcRenderer } = require("electron");

const versionArg = process.argv.find((arg) => arg.startsWith("--saqr-version="));
const version = versionArg ? versionArg.slice("--saqr-version=".length) : "";

contextBridge.exposeInMainWorld(
  "saqrDesktop",
  Object.freeze({
    version,
    /**
     * Prints the current page. `{ silent: true }` prints straight to the printer chosen in
     * the app's settings, or shows the print dialog when none is chosen. `copies` is 1–10.
     * Resolves to `{ ok: true }` or `{ ok: false, error }`.
     */
    print: (options) => ipcRenderer.invoke("saqr:print", options),
    /** Sending the campaigns from this computer (`src/lib/desktop-app.ts` in the site describes it). */
    sender: Object.freeze({
      status: () => ipcRenderer.invoke("saqr:sender-status"),
      register: (key) => ipcRenderer.invoke("saqr:sender-register", key),
      wake: () => ipcRenderer.invoke("saqr:sender-wake"),
    }),
  }),
);
