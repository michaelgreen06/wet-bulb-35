import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { clientRuntimeSource, renderHotspotPage, renderGlobalGridHotspotPage } from "../lib/page-renderer.mjs";

const now = Date.parse("2026-09-22T12:00:00Z");
const common = {
  generatedAt: "2026-09-22T00:30:00Z", validFrom: "2026-09-22T01:00:00Z", validTo: "2026-09-23T01:00:00Z",
  method: { name: "Romps", version: "1" },
};
const inhabited = {
  ...common,
  counts: { corpus: 100, candidates: 50, discoveredCandidates: 50, excludedControls: 0 },
  discovery: { initialization: "2026-09-22T00:00:00Z", retrievedAt: "2026-09-22T00:00:00Z" },
  provider: { model: "IFS" },
  hotspots: [{ rank: 1, name: "Dhaka", state: "Dhaka", country: "Bangladesh", path: "/wetbulb-temperature/bangladesh/dhaka/dhaka/", maximumWetBulbC: 30.4, airTemperatureC: 34.2, peakTime: "2026-09-22T15:00:00Z" }],
};
const grid = {
  ...common,
  counts: { published: 1, gridCells: 100, evaluatedWarmCells: 2 },
  model: { initialization: "2026-09-22T00:00:00Z", interval: "three-hourly", source: "ECMWF", resolution: "0.25°" },
  hotspots: [{ rank: 1, latitude: 23.75, longitude: 90.5, maximumWetBulbC: 30.4, airTemperatureC: 34.2, dewPointC: 29.1, peakTime: "2026-09-22T15:00:00Z" }],
};

for (const [label, render, snapshot, values] of [
  ["inhabited", renderHotspotPage, inhabited, [30.4, 34.2]],
  ["grid", renderGlobalGridHotspotPage, grid, [30.4, 34.2, 29.1]],
]) {
  test(`${label} hotspot page retains crawlable Celsius and marks exactly the forecast temperatures`, () => {
    const dom = new JSDOM(render(snapshot, { now, googleAnalyticsId: "" }));
    const doc = dom.window.document;
    const control = doc.querySelector('[data-temperature-unit-control]');
    assert.ok(control);
    assert.equal(control.getAttribute("aria-label"), "Temperature unit");
    assert.deepEqual([...control.options].map((option) => option.value), ["C", "F"]);
    const cells = [...doc.querySelectorAll('[data-temperature-c]')];
    assert.deepEqual(cells.map((cell) => Number(cell.dataset.temperatureC)), values);
    assert.deepEqual(cells.map((cell) => cell.textContent), values.map((value) => `${value.toFixed(1)}°C`));
    assert.equal(doc.querySelector("[data-hotspot-window-state]").hasAttribute("data-temperature-c"), false);
    dom.window.close();
  });
}

function run(unit = null, language = "en-US", blocked = false) {
  const dom = new JSDOM('<label>Temperature unit <select aria-label="Temperature unit" data-temperature-unit-control><option value="C">°C</option><option value="F">°F</option></select></label><span data-temperature-c="30.4" data-temperature-digits="1">30.4°C</span><span data-temperature-c="-0.001" data-temperature-digits="1">-0.0°C</span>', {
    url: "https://www.wetbulb35.com/wetbulb-temperature/forecast/global-hotspots/", runScripts: "outside-only",
  });
  const { window } = dom;
  Object.defineProperty(window.navigator, "language", { value: language, configurable: true });
  if (unit) window.localStorage.setItem("wetbulb35.temperatureUnit", unit);
  if (blocked) {
    Object.defineProperty(window, "localStorage", { get() { throw new Error("blocked"); } });
  }
  window.fetch = async () => ({ ok: true, json: async () => [] });
  window.eval(clientRuntimeSource());
  return dom;
}

test("locale default and explicit persisted choice update temperatures without fetching weather", async () => {
  const dom = run();
  const { document, localStorage, Event } = dom.window;
  await new Promise((resolve) => setTimeout(resolve, 0));
  const cells = document.querySelectorAll("[data-temperature-c]");
  const control = document.querySelector("[data-temperature-unit-control]");
  assert.equal(control.value, "F");
  assert.equal(cells[0].textContent, "86.7°F");
  assert.equal(cells[1].textContent, "32.0°F");
  control.value = "C";
  control.dispatchEvent(new Event("change", { bubbles: true }));
  assert.equal(cells[0].textContent, "30.4°C");
  assert.equal(cells[1].textContent, "0.0°C");
  assert.equal(localStorage.getItem("wetbulb35.temperatureUnit"), "C");
  dom.window.close();
  const second = run("F", "fr-FR");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(second.window.document.querySelector("[data-temperature-c]").textContent, "86.7°F");
  second.window.close();
});

test("preference changes from another tab update rendered temperatures without weather requests", async () => {
  const dom = run("C", "fr-FR");
  await new Promise((resolve) => setTimeout(resolve, 0));
  const { window } = dom;
  const control = window.document.querySelector("[data-temperature-unit-control]");
  const cell = window.document.querySelector("[data-temperature-c]");
  let requests = 0;
  window.fetch = async () => { requests += 1; throw new Error("unexpected fetch"); };
  window.dispatchEvent(new window.StorageEvent("storage", {
    key: "wetbulb35.temperatureUnit", newValue: "F", storageArea: window.localStorage,
  }));
  assert.equal(control.value, "F");
  assert.equal(cell.textContent, "86.7°F");
  window.dispatchEvent(new window.StorageEvent("storage", {
    key: "unrelated", newValue: "C", storageArea: window.localStorage,
  }));
  assert.equal(control.value, "F");
  window.dispatchEvent(new window.StorageEvent("storage", {
    key: "wetbulb35.temperatureUnit", newValue: "invalid", storageArea: window.localStorage,
  }));
  assert.equal(control.value, "F");
  assert.equal(requests, 0);
  dom.window.close();
});

test("clearing preferences in another tab restores the locale default", async () => {
  const dom = run("F", "fr-FR");
  await new Promise((resolve) => setTimeout(resolve, 0));
  const { window } = dom;
  const control = window.document.querySelector("[data-temperature-unit-control]");
  const cell = window.document.querySelector("[data-temperature-c]");
  assert.equal(control.value, "F");
  window.localStorage.clear();
  window.dispatchEvent(new window.StorageEvent("storage", {
    key: null, newValue: null, storageArea: window.localStorage,
  }));
  assert.equal(control.value, "C");
  assert.equal(cell.textContent, "30.4°C");
  dom.window.close();
});

test("blocked storage falls back to locale and still allows in-page choice", async () => {
  const dom = run(null, "fr-FR", true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const control = dom.window.document.querySelector("[data-temperature-unit-control]");
  assert.equal(control.value, "C");
  control.value = "F";
  control.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
  assert.equal(dom.window.document.querySelector("[data-temperature-c]").textContent, "86.7°F");
  dom.window.close();
});
