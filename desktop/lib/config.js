"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { normalizeAddress } = require("./address");

const DEFAULT_URL = "https://saqr-educational-center.vercel.app";
const MAX_RECENT = 5;

function defaultConfig() {
  return { url: DEFAULT_URL, recentUrls: [], printer: null };
}

function readJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

/** Writes through a temporary file so a crash never leaves half a file behind. */
function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), "utf8");
  fs.renameSync(tmp, filePath);
}

/** Cleans any parsed value into a valid config, falling back to the defaults field by field. */
function sanitizeConfig(raw) {
  const config = defaultConfig();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return config;
  const url = normalizeAddress(raw.url);
  if (url) config.url = url;
  if (Array.isArray(raw.recentUrls)) {
    const seen = new Set();
    for (const item of raw.recentUrls) {
      const recent = normalizeAddress(item);
      if (recent && !seen.has(recent)) {
        seen.add(recent);
        config.recentUrls.push(recent);
      }
      if (config.recentUrls.length >= MAX_RECENT) break;
    }
  }
  if (typeof raw.printer === "string" && raw.printer.trim() && raw.printer.length <= 512) {
    config.printer = raw.printer;
  }
  return config;
}

/** Loads the config; a missing or corrupt file gives the defaults. */
function loadConfig(filePath) {
  return sanitizeConfig(readJson(filePath));
}

function saveConfig(filePath, config) {
  const clean = sanitizeConfig(config);
  writeJson(filePath, clean);
  return clean;
}

/** Puts `url` first in the recent list, without duplicates, keeping at most five. */
function withRecent(recentUrls, url) {
  const list = [url, ...(Array.isArray(recentUrls) ? recentUrls : [])];
  return [...new Set(list)].slice(0, MAX_RECENT);
}

/** Window size and position, kept in its own file next to the config. */
function loadWindowState(filePath) {
  const raw = readJson(filePath);
  if (!raw || typeof raw !== "object") return null;
  const { x, y, width, height, maximized } = raw;
  const nums = [x, y, width, height];
  if (!nums.every((n) => Number.isInteger(n))) return null;
  if (width < 400 || height < 300) return null;
  return { x, y, width, height, maximized: maximized === true };
}

function saveWindowState(filePath, state) {
  writeJson(filePath, state);
}

module.exports = {
  DEFAULT_URL,
  MAX_RECENT,
  defaultConfig,
  sanitizeConfig,
  loadConfig,
  saveConfig,
  withRecent,
  loadWindowState,
  saveWindowState,
};
