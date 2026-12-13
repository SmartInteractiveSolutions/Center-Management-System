"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { checkAddress } = require("../lib/check-address");

function fakeFetch(status) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    return { status };
  };
  fn.calls = calls;
  return fn;
}

test("200 from /ar/login is accepted", async () => {
  const fetchImpl = fakeFetch(200);
  const result = await checkAddress("http://localhost:3000/", { fetchImpl });
  assert.deepEqual(result, { ok: true, url: "http://localhost:3000" });
  assert.equal(fetchImpl.calls.length, 1);
  assert.equal(fetchImpl.calls[0].url, "http://localhost:3000/ar/login");
  assert.equal(fetchImpl.calls[0].init.method, "GET");
  assert.equal(fetchImpl.calls[0].init.redirect, "manual");
});

test("302 is refused", async () => {
  const result = await checkAddress("https://example.com", { fetchImpl: fakeFetch(302) });
  assert.equal(result.ok, false);
});

test("500 is refused", async () => {
  const result = await checkAddress("https://example.com", { fetchImpl: fakeFetch(500) });
  assert.equal(result.ok, false);
});

test("a network error is refused", async () => {
  const fetchImpl = async () => {
    throw new TypeError("fetch failed");
  };
  const result = await checkAddress("https://example.com", { fetchImpl });
  assert.deepEqual(result, { ok: false, reason: "network" });
});

test("no answer within the timeout is refused, and the request is aborted", async () => {
  let aborted = false;
  const fetchImpl = (_url, init) =>
    new Promise(() => {
      init.signal.addEventListener("abort", () => {
        aborted = true;
      });
    });
  const started = Date.now();
  const result = await checkAddress("https://example.com", { fetchImpl, timeoutMs: 50 });
  assert.deepEqual(result, { ok: false, reason: "timeout" });
  assert.ok(Date.now() - started < 2000);
  assert.equal(aborted, true);
});

test("the default timeout is 5 seconds", () => {
  assert.equal(require("../lib/check-address").DEFAULT_TIMEOUT_MS, 5000);
});

test("a bad URL is refused without any request", async () => {
  for (const bad of ["", "javascript:alert(1)", "file:///C:/x", "http://", "ftp://example.com", 42]) {
    const fetchImpl = fakeFetch(200);
    const result = await checkAddress(bad, { fetchImpl });
    assert.deepEqual(result, { ok: false, reason: "invalid" }, `input=${String(bad)}`);
    assert.equal(fetchImpl.calls.length, 0);
  }
});

test("plain http to a public host is refused as insecure without any request", async () => {
  for (const bad of ["http://example.com", "http://localhost.evil.com", "http://10.example.com"]) {
    const fetchImpl = fakeFetch(200);
    const result = await checkAddress(bad, { fetchImpl });
    assert.deepEqual(result, { ok: false, reason: "insecure" }, `input=${bad}`);
    assert.equal(fetchImpl.calls.length, 0);
  }
});

test("no cookies are sent and the response body is cancelled", async () => {
  let cancelled = false;
  let init;
  const fetchImpl = async (_url, i) => {
    init = i;
    return {
      status: 200,
      body: {
        cancel: async () => {
          cancelled = true;
        },
      },
    };
  };
  const result = await checkAddress("https://example.com", { fetchImpl });
  assert.equal(result.ok, true);
  assert.equal(init.credentials, "omit");
  assert.equal(cancelled, true);
});
