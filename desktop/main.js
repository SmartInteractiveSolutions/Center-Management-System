"use strict";

const { app, BrowserWindow, Menu, ipcMain, screen, session, shell } = require("electron");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const configStore = require("./lib/config");
const { isAllowedUrl, isExternalAllowed } = require("./lib/origin");
const { validatePrintOptions } = require("./lib/print-options");
const { checkAddress } = require("./lib/check-address");
const { isPermissionAllowed } = require("./lib/permissions");

const APP_TITLE = "سنتر صقر";
const START_PATH = "/ar/admin";
const ADDRESS_ERROR = "العنوان ده مش بيرد. اتأكد منه وجرّب تاني.";
const ICON = path.join(__dirname, "assets", "icon.ico");
const OFFLINE_PAGE = path.join(__dirname, "pages", "offline.html");
const SETTINGS_PAGE = path.join(__dirname, "pages", "settings.html");
const SETTINGS_PAGE_URL = pathToFileURL(SETTINGS_PAGE).href;
const ERR_ABORTED = -3;

let configPath;
let windowStatePath;
let config;
let mainWindow = null;
let settingsWindow = null;
/** The last page of the site the main window showed or tried to show; the offline page returns here. */
let lastUrl = null;

function startUrl() {
  return config.url + START_PATH;
}

function secureWebPreferences(extra = {}) {
  return {
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webSecurity: true,
    webviewTag: false,
    spellcheck: false,
    devTools: !app.isPackaged,
    ...extra,
  };
}

function openExternal(url) {
  if (isExternalAllowed(url)) shell.openExternal(url).catch(() => {});
}

// ---------- Window size and position ----------

function isOnSomeDisplay(bounds) {
  return screen.getAllDisplays().some(({ workArea: a }) => {
    const w = Math.min(a.x + a.width, bounds.x + bounds.width) - Math.max(a.x, bounds.x);
    const h = Math.min(a.y + a.height, bounds.y + bounds.height) - Math.max(a.y, bounds.y);
    return w >= 100 && h >= 100;
  });
}

function saveWindowState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    configStore.saveWindowState(windowStatePath, {
      ...mainWindow.getNormalBounds(),
      maximized: mainWindow.isMaximized(),
    });
  } catch {
    // Not being able to remember the window is not worth interrupting anyone.
  }
}

// ---------- Main window ----------

function showOffline(failedUrl) {
  if (failedUrl && isAllowedUrl(failedUrl, config.url)) lastUrl = failedUrl;
  const target = lastUrl && isAllowedUrl(lastUrl, config.url) ? lastUrl : startUrl();
  mainWindow.loadFile(OFFLINE_PAGE, { query: { target } }).catch(() => {});
}

function loadSite(url) {
  lastUrl = url;
  mainWindow.loadURL(url).catch(() => {
    // did-fail-load shows the offline page.
  });
}

function handleShortcuts(event, input) {
  if (input.type !== "keyDown") return;
  const key = input.key.toLowerCase();
  const ctrl = input.control || input.meta;
  if (ctrl && input.shift && key === "s") {
    event.preventDefault();
    openSettings();
  } else if (key === "f5" || (ctrl && !input.shift && key === "r")) {
    event.preventDefault();
    mainWindow.webContents.reload();
  } else if (ctrl && (key === "=" || key === "+")) {
    event.preventDefault();
    mainWindow.webContents.setZoomLevel(Math.min(mainWindow.webContents.getZoomLevel() + 0.5, 4));
  } else if (ctrl && key === "-") {
    event.preventDefault();
    mainWindow.webContents.setZoomLevel(Math.max(mainWindow.webContents.getZoomLevel() - 0.5, -3));
  } else if (ctrl && key === "0") {
    event.preventDefault();
    mainWindow.webContents.setZoomLevel(0);
  } else if (!app.isPackaged && ctrl && input.shift && key === "i") {
    event.preventDefault();
    mainWindow.webContents.toggleDevTools();
  }
}

function createMainWindow() {
  const state = configStore.loadWindowState(windowStatePath);
  const usable = state && isOnSomeDisplay(state);
  mainWindow = new BrowserWindow({
    title: APP_TITLE,
    icon: ICON,
    show: false,
    width: usable ? state.width : 1280,
    height: usable ? state.height : 800,
    ...(usable ? { x: state.x, y: state.y } : {}),
    minWidth: 800,
    minHeight: 600,
    backgroundColor: "#1B0F08",
    autoHideMenuBar: true,
    webPreferences: secureWebPreferences({
      preload: path.join(__dirname, "preload.js"),
      additionalArguments: [`--saqr-version=${app.getVersion()}`],
    }),
  });
  mainWindow.setMenuBarVisibility(false);
  if (!usable || state.maximized) mainWindow.maximize();
  mainWindow.once("ready-to-show", () => mainWindow.show());

  const contents = mainWindow.webContents;
  // Keep the window titled «سنتر صقر» whatever the page title is.
  mainWindow.on("page-title-updated", (event) => event.preventDefault());
  contents.on("before-input-event", handleShortcuts);
  contents.on("did-navigate", (_e, url) => {
    if (isAllowedUrl(url, config.url)) lastUrl = url;
  });
  contents.on("did-navigate-in-page", (_e, url, isMainFrame) => {
    if (isMainFrame && isAllowedUrl(url, config.url)) lastUrl = url;
  });
  contents.on("did-fail-load", (_e, errorCode, _desc, validatedUrl, isMainFrame) => {
    if (!isMainFrame || errorCode === ERR_ABORTED) return;
    if (validatedUrl && validatedUrl.startsWith("file:")) return;
    showOffline(validatedUrl);
  });
  contents.on("render-process-gone", (_e, details) => {
    if (details.reason !== "clean-exit") loadSite(lastUrl || startUrl());
  });

  mainWindow.on("close", saveWindowState);
  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  loadSite(startUrl());
}

/** Same-origin pages the site opens in a new window: no preload, same restrictions. */
function openChildWindow(url) {
  const child = new BrowserWindow({
    title: APP_TITLE,
    icon: ICON,
    width: 1100,
    height: 800,
    backgroundColor: "#1B0F08",
    autoHideMenuBar: true,
    webPreferences: secureWebPreferences(),
  });
  child.setMenuBarVisibility(false);
  child.loadURL(url).catch(() => {});
}

// ---------- Settings window ----------

function openSettings() {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.focus();
    return;
  }
  settingsWindow = new BrowserWindow({
    title: `الإعدادات — ${APP_TITLE}`,
    icon: ICON,
    parent: mainWindow || undefined,
    modal: !!mainWindow,
    width: 560,
    height: 600,
    resizable: false,
    minimizable: false,
    maximizable: false,
    show: false,
    backgroundColor: "#1B0F08",
    autoHideMenuBar: true,
    webPreferences: secureWebPreferences({ preload: path.join(__dirname, "settings-preload.js") }),
  });
  settingsWindow.setMenuBarVisibility(false);
  settingsWindow.once("ready-to-show", () => settingsWindow.show());
  settingsWindow.webContents.on("before-input-event", (event, input) => {
    if (input.type === "keyDown" && input.key === "Escape") {
      event.preventDefault();
      settingsWindow.close();
    }
  });
  settingsWindow.on("closed", () => {
    settingsWindow = null;
  });
  settingsWindow.loadFile(SETTINGS_PAGE).catch(() => {});
}

function isFromSettings(event) {
  if (!settingsWindow || settingsWindow.isDestroyed()) return false;
  if (event.sender !== settingsWindow.webContents) return false;
  const frameUrl = event.senderFrame ? event.senderFrame.url : "";
  return frameUrl.split(/[?#]/)[0] === SETTINGS_PAGE_URL;
}

async function listPrinters() {
  const source = mainWindow && !mainWindow.isDestroyed() ? mainWindow : settingsWindow;
  if (!source) return [];
  try {
    const printers = await source.webContents.getPrintersAsync();
    return printers.map((p) => ({
      name: p.name,
      displayName: p.displayName || p.name,
      isDefault: !!p.isDefault,
    }));
  } catch {
    return [];
  }
}

function registerIpc() {
  ipcMain.handle("saqr:print", async (event, options) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
      return { ok: false, error: "forbidden" };
    }
    const frame = event.senderFrame;
    if (!frame || frame !== event.sender.mainFrame || !isAllowedUrl(frame.url, config.url)) {
      return { ok: false, error: "forbidden" };
    }
    const checked = validatePrintOptions(options);
    if (!checked.ok) return { ok: false, error: checked.error };

    const silent = checked.value.silent && !!config.printer;
    const printOptions = { silent, copies: checked.value.copies, printBackground: true };
    if (silent) printOptions.deviceName = config.printer;
    return new Promise((resolve) => {
      event.sender.print(printOptions, (success, failureReason) => {
        resolve(success ? { ok: true } : { ok: false, error: failureReason || "print failed" });
      });
    });
  });

  ipcMain.handle("settings:load", async (event) => {
    if (!isFromSettings(event)) return null;
    return {
      url: config.url,
      defaultUrl: configStore.DEFAULT_URL,
      recentUrls: config.recentUrls,
      printer: config.printer,
      printers: await listPrinters(),
    };
  });

  ipcMain.handle("settings:save", async (event, input) => {
    if (!isFromSettings(event)) return { ok: false, error: "forbidden" };
    if (!input || typeof input !== "object") return { ok: false, error: ADDRESS_ERROR };
    const printer = input.printer;
    if (printer !== null && (typeof printer !== "string" || printer.length > 512)) {
      return { ok: false, error: "الطابعة دي مش موجودة." };
    }
    if (printer && printer !== config.printer) {
      const printers = await listPrinters();
      if (!printers.some((p) => p.name === printer)) return { ok: false, error: "الطابعة دي مش موجودة." };
    }

    const result = await checkAddress(input.url);
    if (!result.ok) return { ok: false, error: ADDRESS_ERROR };

    const changed = result.url !== config.url;
    config = configStore.saveConfig(configPath, {
      url: result.url,
      recentUrls: configStore.withRecent(config.recentUrls, result.url),
      printer: printer || null,
    });
    if (changed && mainWindow && !mainWindow.isDestroyed()) loadSite(startUrl());
    return { ok: true, url: config.url };
  });
}

// ---------- App-wide rules ----------

function hardenWebContents(contents) {
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.on("will-navigate", (event, url) => {
    if (isAllowedUrl(url, config.url)) return;
    event.preventDefault();
    openExternal(url);
  });
  contents.on("will-redirect", (event, url) => {
    if (isAllowedUrl(url, config.url)) return;
    event.preventDefault();
    openExternal(url);
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (isAllowedUrl(url, config.url)) openChildWindow(url);
    else openExternal(url);
    return { action: "deny" };
  });
}

function restrictPermissions() {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(
      isPermissionAllowed({
        permission,
        requestingUrl: (details && details.requestingUrl) || contents.getURL(),
        configuredUrl: config.url,
        mediaTypes: details && details.mediaTypes,
      }),
    );
  });
  ses.setPermissionCheckHandler((contents, permission, requestingOrigin, details) => {
    return isPermissionAllowed({
      permission,
      requestingUrl: requestingOrigin || (contents ? contents.getURL() : ""),
      configuredUrl: config.url,
      mediaTypes: details && details.mediaType ? [details.mediaType] : [],
    });
  });
}

// ---------- Start ----------

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.on("web-contents-created", (_e, contents) => hardenWebContents(contents));
  app.on("window-all-closed", () => app.quit());

  app.whenReady().then(() => {
    configPath = path.join(app.getPath("userData"), "config.json");
    windowStatePath = path.join(app.getPath("userData"), "window-state.json");
    config = configStore.loadConfig(configPath);
    try {
      // Writes the defaults on first run and repairs a corrupt file.
      config = configStore.saveConfig(configPath, config);
    } catch {
      // A read-only profile still runs with the loaded config.
    }
    Menu.setApplicationMenu(null);
    restrictPermissions();
    registerIpc();
    createMainWindow();
  });
}
