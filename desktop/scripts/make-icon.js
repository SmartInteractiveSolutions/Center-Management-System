"use strict";

// Builds assets/icon.ico from the brand kit's rounded app icon.
// Run with `npm run icon` (it needs Electron for image resizing). The result is committed,
// so this only has to be run again when the brand icon changes.

const { app, nativeImage } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const SOURCE = path.join(__dirname, "..", "..", "brand-kit", "png", "app-icon", "icon-rounded-512.png");
const TARGET = path.join(__dirname, "..", "assets", "icon.ico");
const SIZES = [16, 24, 32, 48, 64, 128, 256];

/** An ICO file whose entries are PNG images (supported since Windows Vista). */
function buildIco(pngs) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  const entries = [];
  let offset = 6 + 16 * pngs.length;
  for (const { size, data } of pngs) {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size >= 256 ? 0 : size, 0);
    entry.writeUInt8(size >= 256 ? 0 : size, 1);
    entry.writeUInt8(0, 2);
    entry.writeUInt8(0, 3);
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(data.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += data.length;
    entries.push(entry);
  }
  return Buffer.concat([header, ...entries, ...pngs.map((p) => p.data)]);
}

app.whenReady().then(() => {
  const source = nativeImage.createFromPath(SOURCE);
  if (source.isEmpty()) {
    console.error(`Could not read ${SOURCE}`);
    app.exit(1);
    return;
  }
  const pngs = SIZES.map((size) => ({
    size,
    data: source.resize({ width: size, height: size, quality: "best" }).toPNG(),
  }));
  fs.mkdirSync(path.dirname(TARGET), { recursive: true });
  fs.writeFileSync(TARGET, buildIco(pngs));
  console.log(`Wrote ${TARGET}`);
  app.exit(0);
});
