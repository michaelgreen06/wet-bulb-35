import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { clientRuntimeSource, pageHtml } from "../lib/page-renderer.mjs";

const city = { name: "Houston", state: "Texas", country: "United States", lat: 29.76, lng: -95.37 };
const dates = ["2026-09-20", "2026-09-21", "2026-09-22", "2026-09-23", "2026-09-24"];

async function run({ unit = null, language = "en-US", noPeak = false, invalidPeak = null, invalidPeakTime = null, invalidDate = null, timezone = "America/Chicago", utcOffsetSeconds = -18_000, retrievedAt = "2026-09-20T15:00:00Z", now = "2026-09-20T15:00:00Z" } = {}) {
  const dom = new JSDOM(pageHtml(city, { forecastEnabled: true }), {
    url: "https://www.wetbulb35.com/wetbulb-temperature/united-states/texas/houston/",
    runScripts: "outside-only",
  });
  Object.defineProperty(dom.window.navigator, "language", { value: language, configurable: true });
  dom.window.Date.now = () => Date.parse(now);
  if (unit) dom.window.localStorage.setItem("wetbulb35.temperatureUnit", unit);
  const requests = [];
  dom.window.fetch = async (url) => {
    requests.push(String(url));
    const payload = String(url).startsWith("/api/forecast?") ? {
      timezone, utcOffsetSeconds, retrievedAt,
      days: dates.map((date, index) => ({ date: index === 2 && invalidDate !== null ? invalidDate : date, maximumWetBulbC: index === 2 && invalidPeak !== null ? invalidPeak : noPeak && index === 0 ? null : 25 + index,
        peakLocalTime: index === 2 && invalidPeakTime !== null ? invalidPeakTime : noPeak && index === 0 ? null : `${index === 2 && invalidDate !== null ? invalidDate : date}T15:00` })),
    } : { location: { name: "Houston", lat: 29.76, lng: -95.37 },
      weather: { wetBulb: 20, temperature: 25, humidity: 50, timestamp: "2026-09-20T15:00:00Z" } };
    return { ok: true, status: 200, json: async () => payload };
  };
  dom.window.eval(clientRuntimeSource());
  for (let i = 0; i < 30 && dom.window.document.querySelectorAll("[data-forecast-days] > div").length !== 5; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return { dom, requests };
}

test("forecast loading and failures have accessible status and alert announcements", () => {
  const dom = new JSDOM(pageHtml(city, { forecastEnabled: true }));
  const widget = dom.window.document.querySelector("[data-forecast-widget]");
  assert.equal(widget.querySelector("[data-forecast-status]").getAttribute("role"), "status");
  assert.equal(widget.querySelector("[data-forecast-error]").getAttribute("role"), "alert");
  assert.equal(widget.querySelector("[data-forecast-error]").hidden, true);
  dom.window.close();
});

test("five-day forecast follows locale default and shared unit control without refetching", async () => {
  const { dom, requests } = await run();
  const doc = dom.window.document;
  const cards = [...doc.querySelectorAll("[data-forecast-days] > div")];
  assert.equal(cards.length, 5);
  assert.equal(cards[0].querySelector("[data-temperature-c]")?.textContent, "77.0°F");
  assert.equal(cards[0].querySelector("[data-temperature-c]")?.dataset.temperatureC, "25");
  const before = requests.length;
  const control = doc.querySelector("[data-weather-widget] [data-temperature-unit-control]");
  control.value = "C";
  control.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
  assert.deepEqual(cards.map((card) => card.querySelector("[data-temperature-c]")?.textContent),
    ["25.0°C", "26.0°C", "27.0°C", "28.0°C", "29.0°C"]);
  assert.equal(requests.length, before);
  assert.equal(dom.window.localStorage.getItem("wetbulb35.temperatureUnit"), "C");
  dom.window.close();
});

test("invalid numeric forecast peaks show an unavailable state without partial cards", async () => {
  for (const invalidPeak of [NaN, Infinity]) {
    const { dom, requests } = await run({ invalidPeak });
    const doc = dom.window.document;
    assert.equal(doc.querySelector("[data-forecast-status]").textContent, "Unavailable");
    assert.equal(doc.querySelector("[data-forecast-days]").children.length, 0);
    assert.equal(doc.querySelector("[data-forecast-error]").hidden, false);
    assert.doesNotMatch(doc.body.textContent, /NaN|Infinity/);
    assert.equal(requests.filter((url) => url.startsWith("/api/forecast?")).length, 1);
    dom.window.close();
  }
});

test("invalid forecast peak local time cannot render a misleading partial card", async () => {
  for (const invalidPeakTime of ["bad", "2026-09-22T29:99", "2026-09-21T15:00"]) {
    const { dom, requests } = await run({ invalidPeakTime });
    const doc = dom.window.document;
    assert.equal(doc.querySelector("[data-forecast-status]").textContent, "Unavailable");
    assert.equal(doc.querySelector("[data-forecast-days]").children.length, 0);
    assert.equal(doc.querySelector("[data-forecast-error]").hidden, false);
    assert.equal(requests.filter((url) => url.startsWith("/api/forecast?")).length, 1);
    dom.window.close();
  }
});

test("invalid forecast calendar dates cannot normalize into misleading cards", async () => {
  for (const invalidDate of ["2026-09-31", "2026-13-22", "2026-9-22"]) {
    const { dom, requests } = await run({ invalidDate });
    const doc = dom.window.document;
    assert.equal(doc.querySelector("[data-forecast-status]").textContent, "Unavailable");
    assert.equal(doc.querySelector("[data-forecast-days]").children.length, 0);
    assert.equal(doc.querySelector("[data-forecast-error]").hidden, false);
    assert.equal(requests.filter((url) => url.startsWith("/api/forecast?")).length, 1);
    dom.window.close();
  }
});

test("duplicate or skipped forecast days cannot appear as a complete five-day forecast", async () => {
  for (const invalidDate of ["2026-09-21", "2026-09-24"]) {
    const { dom, requests } = await run({ invalidDate });
    const doc = dom.window.document;
    assert.equal(doc.querySelector("[data-forecast-status]").textContent, "Unavailable");
    assert.equal(doc.querySelector("[data-forecast-days]").children.length, 0);
    assert.equal(doc.querySelector("[data-forecast-error]").hidden, false);
    assert.equal(requests.filter((url) => url.startsWith("/api/forecast?")).length, 1);
    dom.window.close();
  }
});

test("forecast starting before the current local day is marked stale even when recently retrieved", async () => {
  const result = await run({ retrievedAt: "2026-09-22T15:00:00Z", now: "2026-09-22T15:00:00Z" });
  const doc = result.dom.window.document;
  assert.equal(doc.querySelector("[data-forecast-status]").textContent, "Stale");
  assert.equal(doc.querySelectorAll("[data-forecast-days] > div").length, 5);
  assert.match(doc.querySelector("[data-forecast-updated]").textContent, /forecast window may be out of date/i);
  assert.equal(result.requests.filter((url) => url.startsWith("/api/forecast?")).length, 1);
  result.dom.window.close();
});

test("forecast starting after the current local day is marked stale even when recently retrieved", async () => {
  const result = await run({ retrievedAt: "2026-09-19T15:00:00Z", now: "2026-09-19T15:00:00Z" });
  const doc = result.dom.window.document;
  assert.equal(doc.querySelector("[data-forecast-status]").textContent, "Stale");
  assert.equal(doc.querySelectorAll("[data-forecast-days] > div").length, 5);
  assert.match(doc.querySelector("[data-forecast-updated]").textContent, /forecast window has not started/i);
  assert.equal(result.requests.filter((url) => url.startsWith("/api/forecast?")).length, 1);
  result.dom.window.close();
});

test("missing or malformed forecast retrieval time is stale but keeps valid forecast cards", async () => {
  for (const retrievedAt of [null, "not-a-timestamp"]) {
    const { dom, requests } = await run({ retrievedAt });
    const doc = dom.window.document;
    assert.equal(doc.querySelector("[data-forecast-status]").textContent, "Stale");
    assert.equal(doc.querySelectorAll("[data-forecast-days] > div").length, 5);
    assert.match(doc.querySelector("[data-forecast-updated]").textContent, /update time unknown/i);
    assert.doesNotMatch(doc.body.textContent, /Invalid Date/);
    assert.equal(requests.filter((url) => url.startsWith("/api/forecast?")).length, 1);
    dom.window.close();
  }
});

test("invalid forecast timezone is rejected even without a retrieval timestamp", async () => {
  const { dom, requests } = await run({ timezone: "Invalid/Timezone", retrievedAt: null });
  const doc = dom.window.document;
  assert.equal(doc.querySelector("[data-forecast-status]").textContent, "Unavailable");
  assert.equal(doc.querySelector("[data-forecast-days]").children.length, 0);
  assert.equal(doc.querySelector("[data-forecast-error]").hidden, false);
  assert.equal(requests.filter((url) => url.startsWith("/api/forecast?")).length, 1);
  dom.window.close();
});

test("missing or implausible local offset keeps forecast cards but cannot claim freshness", async () => {
  for (const utcOffsetSeconds of [null, 999_999_999]) {
    const { dom, requests } = await run({ utcOffsetSeconds });
    const doc = dom.window.document;
    assert.equal(doc.querySelector("[data-forecast-status]").textContent, "Stale");
    assert.equal(doc.querySelectorAll("[data-forecast-days] > div").length, 5);
    assert.match(doc.querySelector("[data-forecast-updated]").textContent, /local forecast date unknown/i);
    assert.equal(requests.filter((url) => url.startsWith("/api/forecast?")).length, 1);
    dom.window.close();
  }
});

test("unknown local offset retains the valid no-remaining-peak sentinel without claiming today", async () => {
  const { dom, requests } = await run({ utcOffsetSeconds: null, noPeak: true });
  const doc = dom.window.document;
  assert.equal(doc.querySelector("[data-forecast-status]").textContent, "Stale");
  assert.equal(doc.querySelectorAll("[data-forecast-days] > div").length, 5);
  assert.match(doc.querySelector("[data-forecast-days] > div").textContent, /No upcoming hourly peak for this day/);
  assert.doesNotMatch(doc.querySelector("[data-forecast-days] > div").textContent, /Today \(remaining hours\)/);
  assert.match(doc.querySelector("[data-forecast-updated]").textContent, /local forecast date unknown/i);
  assert.equal(requests.filter((url) => url.startsWith("/api/forecast?")).length, 1);
  dom.window.close();
});

test("old or future-dated forecast retrieval stays readable with a visible stale warning", async () => {
  for (const retrievedAt of ["2026-09-19T12:00:00Z", "2026-09-20T16:00:00Z"]) {
    const { dom, requests } = await run({ retrievedAt });
    const doc = dom.window.document;
    assert.equal(doc.querySelector("[data-forecast-status]").textContent, "Stale");
    assert.equal(doc.querySelectorAll("[data-forecast-days] > div").length, 5);
    assert.match(doc.querySelector("[data-forecast-updated]").textContent, /may be out of date|appears incorrect/i);
    assert.equal(requests.filter((url) => url.startsWith("/api/forecast?")).length, 1);
    dom.window.close();
  }
});

test("five-day forecast honors stored Fahrenheit on non-US locale and leaves no-peak text untouched", async () => {
  const { dom } = await run({ unit: "F", language: "fr-FR", noPeak: true });
  const cards = [...dom.window.document.querySelectorAll("[data-forecast-days] > div")];
  assert.match(cards[0].textContent, /No upcoming hourly peak today/);
  assert.equal(cards[0].querySelector("[data-temperature-c]"), null);
  assert.equal(cards[1].querySelector("[data-temperature-c]")?.textContent, "78.8°F");
  dom.window.close();
});
