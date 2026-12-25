"use strict";

const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  ipcMain,
  nativeImage,
  net,
  powerMonitor,
  powerSaveBlocker,
  safeStorage,
  screen,
  session,
  shell,
  utilityProcess,
} = require("electron");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const configStore = require("./lib/config");
const { isAllowedUrl, isExternalAllowed } = require("./lib/origin");
const { validatePrintOptions } = require("./lib/print-options");
const { checkAddress } = require("./lib/check-address");
const { parseAddress } = require("./lib/address");
const { isPermissionAllowed } = require("./lib/permissions");
const { createHost } = require("./lib/sender/host");

const APP_TITLE = "سنتر صقر";
const START_PATH = "/ar/admin";
const ADDRESS_ERROR = "العنوان ده مش بيرد. اتأكد منه وجرّب تاني.";
const INSECURE_ERROR = "العنوان لازم يبدأ بـ https.";
const PRINTER_ERROR = "الطابعة دي مش موجودة.";
const SENDER_ON = "الإرسال شغال من الجهاز ده";
const SENDER_BUSY = "بيبعت رسايل دلوقتي";
const SENDER_OFFLINE = "مش واصل للموقع";
const STILL_SENDING = "البرنامج لسه شغال هنا عشان يبعت رسايل الحملات.";
const OPEN_APP = "افتح سنتر صقر";
const QUIT_APP = "اقفل خالص (الإرسال هيقف)";
const PRINT_GAP_MS = 3000;
const CRASH_WINDOW_MS = 60000;
const CRASH_LIMIT = 3;
const ICON = path.join(__dirname, "assets", "icon.ico");
const OFFLINE_PAGE = path.join(__dirname, "pages", "offline.html");
const SETTINGS_PAGE = path.join(__dirname, "pages", "settings.html");
const SETTINGS_PAGE_URL = pathToFileURL(SETTINGS_PAGE).href;
const ERR_ABORTED = -3;
/** Windows opens the app with this at sign-in, on a computer that sends: only the tray icon shows. */
const HIDDEN_ARG = "--hidden";

let configPath;
let windowStatePath;
let config;
let mainWindow = null;
let settingsWindow = null;
/** The last page of the site the main window showed or tried to show; the offline page returns here. */
let lastUrl = null;
/** Set after an address change: clear the back/forward history once the new site has loaded. */
let clearHistoryOnLoad = false;
/** When the main window's renderer crashed recently, for the backoff. */
let crashTimes = [];
let crashTimer = null;
let printing = false;
let lastPrintEnd = 0;
/** Sends the campaigns from this computer, when the site made it one that does (`lib/sender`). */
let sender = null;
let tray = null;
let trayTold = false;
let awakeId = null;
let quitting = false;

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

/** The saved window must overlap its display and keep its title bar below the top of the work area. */
function isOnSomeDisplay(bounds) {
  const { workArea: a } = screen.getDisplayMatching(bounds);
  const w = Math.min(a.x + a.width, bounds.x + bounds.width) - Math.max(a.x, bounds.x);
  const h = Math.min(a.y + a.height, bounds.y + bounds.height) - Math.max(a.y, bounds.y);
  return w >= 100 && h >= 100 && bounds.y >= a.y;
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

function mainAlive() {
  return !!mainWindow && !mainWindow.isDestroyed();
}

function showOffline(failedUrl) {
  if (!mainAlive()) return;
  if (failedUrl && isAllowedUrl(failedUrl, config.url)) lastUrl = failedUrl;
  const target = lastUrl && isAllowedUrl(lastUrl, config.url) ? lastUrl : startUrl();
  mainWindow.loadFile(OFFLINE_PAGE, { query: { target } }).catch(() => {});
}

function loadSite(url) {
  if (!mainAlive()) return;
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
  contents.on("did-finish-load", () => {
    if (clearHistoryOnLoad && isAllowedUrl(contents.getURL(), config.url)) {
      clearHistoryOnLoad = false;
      contents.navigationHistory.clear();
    }
  });
  contents.on("render-process-gone", (_e, details) => {
    if (details.reason === "clean-exit" || !mainAlive()) return;
    const now = Date.now();
    crashTimes = crashTimes.filter((t) => now - t < CRASH_WINDOW_MS).concat(now);
    clearTimeout(crashTimer);
    if (crashTimes.length >= CRASH_LIMIT) {
      // Crashing again and again: stop reloading and let the offline page retry slowly.
      showOffline(lastUrl);
      return;
    }
    // Back off 1 s, then 2 s, before reloading.
    crashTimer = setTimeout(() => loadSite(lastUrl || startUrl()), 1000 * 2 ** (crashTimes.length - 1));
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

/** Only the site's own page in the main window may ask. */
function isFromSite(event) {
  if (!mainAlive() || event.sender !== mainWindow.webContents) return false;
  const frame = event.senderFrame;
  return !!frame && frame === event.sender.mainFrame && isAllowedUrl(frame.url, config.url);
}

function registerIpc() {
  ipcMain.handle("saqr:sender-status", (event) => (isFromSite(event) ? sender.status(config.url) : { senderId: null }));
  ipcMain.handle("saqr:sender-register", (event, key) => (isFromSite(event) ? sender.register(config.url, key) : { ok: false }));
  ipcMain.handle("saqr:sender-wake", (event) => {
    if (isFromSite(event)) sender.wake();
  });

  ipcMain.handle("saqr:print", async (event, options) => {
    if (!isFromSite(event)) return { ok: false, error: "forbidden" };
    const checked = validatePrintOptions(options);
    if (!checked.ok) return { ok: false, error: checked.error };

    // One print at a time, and at least 3 s after the last one finished.
    if (printing || Date.now() - lastPrintEnd < PRINT_GAP_MS) return { ok: false, error: "busy" };

    const silent = checked.value.silent && !!config.printer;
    const printOptions = { silent, copies: checked.value.copies, printBackground: true };
    if (silent) printOptions.deviceName = config.printer;
    printing = true;
    return new Promise((resolve) => {
      const done = (result) => {
        printing = false;
        lastPrintEnd = Date.now();
        resolve(result);
      };
      try {
        event.sender.print(printOptions, (success, failureReason) => {
          done(success ? { ok: true } : { ok: false, error: failureReason || "print failed" });
        });
      } catch {
        done({ ok: false, error: "print failed" });
      }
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
    const address = parseAddress(input.url);
    if (!address.ok) return { ok: false, error: address.reason === "insecure" ? INSECURE_ERROR : ADDRESS_ERROR };
    const printer = input.printer;
    if (printer !== null && (typeof printer !== "string" || printer.length > 512)) {
      return { ok: false, error: PRINTER_ERROR };
    }
    if (printer && printer !== config.printer) {
      const printers = await listPrinters();
      if (!printers.some((p) => p.name === printer)) return { ok: false, error: PRINTER_ERROR };
    }

    // A printer-only change keeps the address, so there is nothing to check.
    const changed = address.url !== config.url;
    if (changed) {
      const result = await checkAddress(address.url, { fetchImpl: (url, init) => net.fetch(url, init) });
      if (!result.ok) {
        return { ok: false, error: result.reason === "insecure" ? INSECURE_ERROR : ADDRESS_ERROR };
      }
    }

    config = configStore.saveConfig(configPath, {
      url: address.url,
      recentUrls: configStore.withRecent(config.recentUrls, address.url),
      printer: printer || null,
    });
    if (changed && mainAlive()) {
      clearHistoryOnLoad = true;
      crashTimes = [];
      loadSite(startUrl());
    }
    return { ok: true, url: config.url };
  });
}

// ---------- Sending from this computer ----------

function showMain() {
  if (!mainAlive()) {
    createMainWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

/** A small preview for the chat, and the picture's size. */
function makeThumbnail(file) {
  const image = nativeImage.createFromPath(file);
  if (image.isEmpty()) return null;
  const { width, height } = image.getSize();
  const small = image.resize(width >= height ? { width: 72 } : { height: 72 }).toJPEG(60);
  return { jpegThumbnail: small.toString("base64"), width, height };
}

/** While this computer sends: a tray icon, starting with Windows, and no sleep in the middle of a campaign. */
function onSenderChange({ active, online, busy }) {
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: active, args: [HIDDEN_ARG] });
  if (active && !tray) {
    tray = new Tray(ICON);
    tray.on("click", showMain);
  }
  if (!active && tray) {
    tray.destroy();
    tray = null;
    if (BrowserWindow.getAllWindows().length === 0) app.quit();
  }
  if (tray) {
    const state = busy ? SENDER_BUSY : online ? SENDER_ON : SENDER_OFFLINE;
    tray.setToolTip(`${APP_TITLE} — ${state}`);
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: state, enabled: false },
        { type: "separator" },
        { label: OPEN_APP, click: showMain },
        { label: QUIT_APP, click: () => app.quit() },
      ]),
    );
  }
  const awake = awakeId !== null;
  if (active && busy && !awake) awakeId = powerSaveBlocker.start("prevent-app-suspension");
  if (!(active && busy) && awake) {
    powerSaveBlocker.stop(awakeId);
    awakeId = null;
  }
}

function startSender() {
  sender = createHost({
    dir: app.getPath("userData"),
    version: app.getVersion(),
    fork: () => utilityProcess.fork(path.join(__dirname, "lib", "sender", "worker.js"), [], { serviceName: "saqr-sender" }),
    safeStorage,
    makeThumbnail,
    onChange: onSenderChange,
  });
  sender.start();
  powerMonitor.on("resume", () => sender.wake());
}

// ---------- App-wide rules ----------

function isSettingsContents(contents) {
  return !!settingsWindow && !settingsWindow.isDestroyed() && settingsWindow.webContents === contents;
}

function hardenWebContents(contents) {
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.on("will-navigate", (event, url) => {
    // The settings page never navigates anywhere.
    if (isSettingsContents(contents)) return event.preventDefault();
    if (isAllowedUrl(url, config.url)) return;
    event.preventDefault();
    openExternal(url);
  });
  contents.on("will-redirect", (event) => {
    if (isSettingsContents(contents)) return event.preventDefault();
    if (!event.isMainFrame || isAllowedUrl(event.url, config.url)) return;
    event.preventDefault();
    openExternal(event.url);
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (isSettingsContents(contents)) return { action: "deny" };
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

const DEBUG_SWITCHES = ["remote-debugging-port", "inspect", "inspect-brk"];
const debugRequested =
  DEBUG_SWITCHES.some((name) => app.commandLine.hasSwitch(name)) ||
  process.argv.some((arg) => /^--(remote-debugging-port|inspect|inspect-brk)(=|$)/i.test(arg));

if (app.isPackaged && debugRequested) {
  // A packaged build never runs with a debugger attached.
  app.exit(1);
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (app.isReady() && sender) showMain();
  });

  app.on("web-contents-created", (_e, contents) => hardenWebContents(contents));
  app.on("window-all-closed", () => {
    if (!sender?.active()) return app.quit();
    if (trayTold || !tray) return;
    trayTold = true;
    tray.displayBalloon({ title: APP_TITLE, content: STILL_SENDING, iconType: "info" });
  });
  app.on("before-quit", (event) => {
    if (quitting || !sender?.active()) return;
    // The message being sent finishes first, so nobody has to wonder whether it went.
    event.preventDefault();
    quitting = true;
    void sender.stop().finally(() => app.quit());
  });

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
    startSender();
    registerIpc();
    if (!(sender.active() && process.argv.includes(HIDDEN_ARG))) createMainWindow();
  });
}
