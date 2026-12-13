"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { isPermissionAllowed } = require("../lib/permissions");

const SITE = "https://saqr-educational-center.vercel.app";
const ask = (overrides) =>
  isPermissionAllowed({
    permission: "media",
    requestingUrl: `${SITE}/ar/admin/scan`,
    configuredUrl: SITE,
    mediaTypes: ["video"],
    ...overrides,
  });

test("the camera is allowed for the configured origin with video only", () => {
  assert.equal(ask({}), true);
  assert.equal(ask({ requestingUrl: SITE }), true);
});

test("audio is denied, alone or with video", () => {
  assert.equal(ask({ mediaTypes: ["audio"] }), false);
  assert.equal(ask({ mediaTypes: ["video", "audio"] }), false);
});

test("media with no or unknown media types is denied", () => {
  assert.equal(ask({ mediaTypes: [] }), false);
  assert.equal(ask({ mediaTypes: undefined }), false);
  assert.equal(ask({ mediaTypes: ["unknown"] }), false);
});

test("the camera is denied for another origin", () => {
  assert.equal(ask({ requestingUrl: "https://evil.example.com/" }), false);
  assert.equal(ask({ requestingUrl: "http://saqr-educational-center.vercel.app/" }), false);
});

test("the camera is denied for the offline and settings pages", () => {
  assert.equal(ask({ requestingUrl: "file:///C:/Program%20Files/Saqr/resources/app.asar/pages/offline.html" }), false);
  assert.equal(ask({ requestingUrl: "file:///C:/Program%20Files/Saqr/resources/app.asar/pages/settings.html" }), false);
});

test("clipboard writes stay allowed on the site only; everything else is denied", () => {
  assert.equal(ask({ permission: "clipboard-sanitized-write", mediaTypes: undefined }), true);
  assert.equal(
    ask({ permission: "clipboard-sanitized-write", requestingUrl: "https://evil.example.com/" }),
    false,
  );
  for (const permission of ["geolocation", "notifications", "clipboard-read", "midi", "openExternal"]) {
    assert.equal(ask({ permission }), false, permission);
  }
});
