"use strict";

// Settings window only (a local page, never the website).
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld(
  "saqrSettings",
  Object.freeze({
    load: () => ipcRenderer.invoke("settings:load"),
    save: (url, printer) => ipcRenderer.invoke("settings:save", { url, printer }),
  }),
);
