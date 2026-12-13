"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
  DEFAULT_URL,
  loadConfig,
  saveConfig,
  withRecent,
  loadWindowState,
  saveWindowState,
} = require("../lib/config");

function tempFile(name = "config.json") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "saqr-desktop-"));
  return path.join(dir, name);
}

test("a missing config file gives the defaults", () => {
  assert.deepEqual(loadConfig(tempFile()), { url: DEFAULT_URL, recentUrls: [], printer: null });
  assert.equal(DEFAULT_URL, "https://saqr-educational-center.vercel.app");
});

test("corrupt JSON gives the defaults", () => {
  const file = tempFile();
  fs.writeFileSync(file, "{ not json", "utf8");
  assert.deepEqual(loadConfig(file), { url: DEFAULT_URL, recentUrls: [], printer: null });
});

test("a JSON value of the wrong shape gives the defaults", () => {
  const file = tempFile();
  fs.writeFileSync(file, "[1,2,3]", "utf8");
  assert.deepEqual(loadConfig(file), { url: DEFAULT_URL, recentUrls: [], printer: null });
});

test("save then load keeps url, recent addresses and printer", () => {
  const file = tempFile();
  const saved = saveConfig(file, {
    url: "http://localhost:3000/",
    recentUrls: ["http://localhost:3000", "https://saqr-educational-center.vercel.app"],
    printer: "Card Printer",
  });
  assert.deepEqual(saved, {
    url: "http://localhost:3000",
    recentUrls: ["http://localhost:3000", "https://saqr-educational-center.vercel.app"],
    printer: "Card Printer",
  });
  assert.deepEqual(loadConfig(file), saved);
});

test("save creates the folder when it does not exist", () => {
  const file = path.join(path.dirname(tempFile()), "nested", "deeper", "config.json");
  saveConfig(file, { url: DEFAULT_URL, recentUrls: [], printer: null });
  assert.ok(fs.existsSync(file));
});

test("bad fields fall back one by one", () => {
  const file = tempFile();
  fs.writeFileSync(
    file,
    JSON.stringify({
      url: "javascript:alert(1)",
      recentUrls: ["file:///C:/x", "https://ok.example.com", 42, "https://ok.example.com/"],
      printer: 7,
    }),
    "utf8",
  );
  assert.deepEqual(loadConfig(file), {
    url: DEFAULT_URL,
    recentUrls: ["https://ok.example.com"],
    printer: null,
  });
});

test("recent addresses are deduplicated, newest first, at most five", () => {
  const list = ["https://a.com", "https://b.com", "https://c.com", "https://d.com", "https://e.com"];
  assert.deepEqual(withRecent(list, "https://c.com"), [
    "https://c.com",
    "https://a.com",
    "https://b.com",
    "https://d.com",
    "https://e.com",
  ]);
  assert.equal(withRecent(list, "https://new.com").length, 5);
  assert.equal(withRecent(list, "https://new.com")[0], "https://new.com");
});

test("window state round-trips and rejects nonsense", () => {
  const file = tempFile("window-state.json");
  assert.equal(loadWindowState(file), null);
  saveWindowState(file, { x: 10, y: 20, width: 1200, height: 800, maximized: true });
  assert.deepEqual(loadWindowState(file), { x: 10, y: 20, width: 1200, height: 800, maximized: true });
  fs.writeFileSync(file, JSON.stringify({ x: "a", y: 0, width: 10, height: 10 }), "utf8");
  assert.equal(loadWindowState(file), null);
  fs.writeFileSync(file, "garbage", "utf8");
  assert.equal(loadWindowState(file), null);
});
