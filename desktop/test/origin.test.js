"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { isAllowedUrl, isExternalAllowed } = require("../lib/origin");
const { normalizeAddress, parseAddress } = require("../lib/address");

const SITE = "https://saqr-educational-center.vercel.app";

test("same-origin pages are allowed", () => {
  assert.equal(isAllowedUrl(`${SITE}/ar/admin`, SITE), true);
  assert.equal(isAllowedUrl(`${SITE}/ar/login?next=%2Far%2Fadmin#top`, SITE), true);
  assert.equal(isAllowedUrl(SITE, SITE), true);
  assert.equal(isAllowedUrl("http://localhost:3000/ar/admin", "http://localhost:3000"), true);
});

test("other hosts, schemes and ports are refused", () => {
  assert.equal(isAllowedUrl("https://evil.example.com/ar/admin", SITE), false);
  assert.equal(isAllowedUrl("https://saqr-educational-center.vercel.app.evil.com/", SITE), false);
  assert.equal(isAllowedUrl("http://saqr-educational-center.vercel.app/ar/admin", SITE), false);
  assert.equal(isAllowedUrl("https://saqr-educational-center.vercel.app:8443/", SITE), false);
  assert.equal(isAllowedUrl("http://localhost:3001/", "http://localhost:3000"), false);
});

test("javascript:, file: and junk are refused", () => {
  assert.equal(isAllowedUrl("javascript:alert(1)", SITE), false);
  assert.equal(isAllowedUrl("file:///C:/Windows/System32/calc.exe", SITE), false);
  assert.equal(isAllowedUrl("data:text/html,<script>alert(1)</script>", SITE), false);
  assert.equal(isAllowedUrl("not a url", SITE), false);
  assert.equal(isAllowedUrl(undefined, SITE), false);
  assert.equal(isAllowedUrl(`${SITE}/ar/admin`, "garbage"), false);
});

test("only http(s) links go to the default browser", () => {
  assert.equal(isExternalAllowed("https://example.com/page"), true);
  assert.equal(isExternalAllowed("http://example.com"), true);
  assert.equal(isExternalAllowed("javascript:alert(1)"), false);
  assert.equal(isExternalAllowed("file:///C:/x.exe"), false);
  assert.equal(isExternalAllowed("ms-settings:"), false);
  assert.equal(isExternalAllowed("mailto:a@b.c"), false);
});

test("addresses normalize to an http(s) origin", () => {
  assert.equal(normalizeAddress(" https://saqr-educational-center.vercel.app/ar/admin "), SITE);
  assert.equal(normalizeAddress("localhost:3000"), "http://localhost:3000");
  assert.equal(normalizeAddress("192.168.1.5:3000"), "http://192.168.1.5:3000");
  assert.equal(normalizeAddress("saqr.example.com"), "https://saqr.example.com");
  assert.equal(normalizeAddress("javascript:alert(1)"), null);
  assert.equal(normalizeAddress("file:///C:/x"), null);
  assert.equal(normalizeAddress("https://user:pass@example.com"), null);
  assert.equal(normalizeAddress(""), null);
  assert.equal(normalizeAddress(null), null);
});

test("look-alike local names are not treated as local", () => {
  // Without a scheme they get https://, never http://.
  assert.equal(normalizeAddress("localhost.evil.com"), "https://localhost.evil.com");
  assert.equal(normalizeAddress("10.example.com"), "https://10.example.com");
  assert.equal(normalizeAddress("127.0.0.1.evil.com"), "https://127.0.0.1.evil.com");
  // With http:// they are refused as insecure.
  assert.deepEqual(parseAddress("http://localhost.evil.com"), { ok: false, reason: "insecure" });
  assert.deepEqual(parseAddress("http://10.example.com"), { ok: false, reason: "insecure" });
});

test("http is allowed only for loopback and private addresses", () => {
  assert.deepEqual(parseAddress("http://example.com"), { ok: false, reason: "insecure" });
  assert.deepEqual(parseAddress("http://172.32.0.1"), { ok: false, reason: "insecure" });
  assert.deepEqual(parseAddress("http://8.8.8.8"), { ok: false, reason: "insecure" });
  assert.deepEqual(parseAddress("http://192.168.1.5:3000"), { ok: true, url: "http://192.168.1.5:3000" });
  assert.deepEqual(parseAddress("localhost:3000"), { ok: true, url: "http://localhost:3000" });
  assert.deepEqual(parseAddress("http://127.0.0.1:3000/x"), { ok: true, url: "http://127.0.0.1:3000" });
  assert.deepEqual(parseAddress("http://10.0.0.7"), { ok: true, url: "http://10.0.0.7" });
  assert.deepEqual(parseAddress("http://172.16.4.2:8080"), { ok: true, url: "http://172.16.4.2:8080" });
  assert.deepEqual(parseAddress("http://[::1]:3000"), { ok: true, url: "http://[::1]:3000" });
  assert.deepEqual(parseAddress("https://example.com"), { ok: true, url: "https://example.com" });
});
