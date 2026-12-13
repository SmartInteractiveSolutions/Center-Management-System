"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { validatePrintOptions } = require("../lib/print-options");

test("no options means a normal print with one copy", () => {
  assert.deepEqual(validatePrintOptions(undefined), { ok: true, value: { silent: false, copies: 1 } });
  assert.deepEqual(validatePrintOptions({}), { ok: true, value: { silent: false, copies: 1 } });
});

test("valid options pass through", () => {
  assert.deepEqual(validatePrintOptions({ silent: true }), { ok: true, value: { silent: true, copies: 1 } });
  assert.deepEqual(validatePrintOptions({ silent: false, copies: 10 }), {
    ok: true,
    value: { silent: false, copies: 10 },
  });
  assert.deepEqual(validatePrintOptions({ copies: 1 }), { ok: true, value: { silent: false, copies: 1 } });
});

test("silent must be a boolean", () => {
  for (const silent of ["true", 1, null, {}]) {
    assert.equal(validatePrintOptions({ silent }).ok, false, `silent=${JSON.stringify(silent)}`);
  }
});

test("copies must be a whole number from 1 to 10", () => {
  for (const copies of [0, 11, -1, 1.5, "2", NaN, Infinity, null]) {
    assert.equal(validatePrintOptions({ copies }).ok, false, `copies=${String(copies)}`);
  }
});

test("unknown keys and non-objects are refused", () => {
  assert.equal(validatePrintOptions({ silent: true, deviceName: "Other" }).ok, false);
  assert.equal(validatePrintOptions({ pageRanges: [] }).ok, false);
  assert.equal(validatePrintOptions("silent").ok, false);
  assert.equal(validatePrintOptions([true]).ok, false);
  assert.equal(validatePrintOptions(true).ok, false);
  assert.equal(validatePrintOptions(new Date()).ok, false);
});
