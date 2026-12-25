"use strict";

const fs = require("node:fs");
const path = require("node:path");

const pause = new Int32Array(new SharedArrayBuffer(4));

/**
 * Replaces a file in one step, so a crash leaves the old one or the new one, never half of one.
 * `flush` also waits until it is on the disk itself, for what must survive a power cut.
 */
function replaceFile(filePath, data, { flush = false } = {}) {
  const tmp = `${filePath}.tmp`;
  const fd = fs.openSync(tmp, "w");
  try {
    fs.writeFileSync(fd, data);
    if (flush) fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(tmp, filePath);
      break;
    } catch (err) {
      // A virus scanner may hold a file for a moment.
      if (attempt >= 10 || !["EPERM", "EBUSY", "EACCES"].includes(err.code)) throw err;
      Atomics.wait(pause, 0, 0, 20);
    }
  }
  if (!flush) return;
  // The new name reaches the disk with the next flush of the file.
  const done = fs.openSync(filePath, "r+");
  try {
    fs.fsyncSync(done);
  } finally {
    fs.closeSync(done);
  }
}

module.exports = { replaceFile, ensureDir: (dir) => fs.mkdirSync(path.resolve(dir), { recursive: true }) };
