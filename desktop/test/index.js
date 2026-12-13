"use strict";

// `node --test desktop/test` resolves the folder to this file, which loads every *.test.js here.
const fs = require("node:fs");
const path = require("node:path");

for (const file of fs.readdirSync(__dirname).filter((f) => f.endsWith(".test.js")).sort()) {
  require(path.join(__dirname, file));
}
