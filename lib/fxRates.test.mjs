import assert from "node:assert/strict";
import test from "node:test";
import { FX_HISTORY_SECONDS, FX_LATEST_SECONDS, rateToMYR } from "./fxRates.mjs";

function jsonResponse(body, ok = true) {
  return { ok, json: async () => body };
}

test("MYR does not call the network", async () => {
  let called = false;
  const rate = await rateToMYR("MYR", "2026-01-01", "2026-12-16", () => {
    called = true;
    throw new Error("network");
  });
  assert.equal(rate, 1);
  assert.equal(called, false);
});

test("USDT is converted with the USD rate", async () => {
  const urls = [];
  const rate = await rateToMYR("usdt", null, "2026-12-16", async (url, revalidate) => {
    urls.push([url, revalidate]);
    return jsonResponse({ result: "success", rates: { MYR: 4.2 } });
  });
  assert.equal(rate, 4.2);
  assert.match(urls[0][0], /\/USD$/);
  assert.equal(urls[0][1], FX_LATEST_SECONDS);
  assert.equal(urls.some(([url]) => url.includes("USDT")), false);
});

test("a past date uses that day's rate, then the latest rate if history is missing", async () => {
  const urls = [];
  const rate = await rateToMYR("USD", "2026-10-02", "2026-12-16", async (url, revalidate) => {
    urls.push([url, revalidate]);
    if (url.includes("/2026-10-02")) return jsonResponse({}, false);
    if (url.includes("open.er-api.com")) throw new Error("down");
    return jsonResponse({ rates: { MYR: 4.5 } });
  });
  assert.equal(rate, 4.5);
  assert.match(urls[0][0], /frankfurter\.dev\/v1\/2026-10-02/);
  assert.equal(urls[0][1], FX_HISTORY_SECONDS);
  assert.match(urls.at(-1)[0], /frankfurter\.dev\/v1\/latest/);
});

test("today skips the historical rate", async () => {
  const urls = [];
  await rateToMYR("USD", "2026-12-16", "2026-12-16", async (url) => {
    urls.push(url);
    return jsonResponse({ result: "success", rates: { MYR: 4 } });
  });
  assert.equal(urls.some((url) => url.includes("/2026-12-16")), false);
});

test("an unknown code does not guess", async () => {
  assert.equal(await rateToMYR("USDX", null, "2026-12-16", async () => jsonResponse({})), null);
});
