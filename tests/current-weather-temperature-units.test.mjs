import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { clientRuntimeSource, pageHtml } from "../lib/page-renderer.mjs";

const city = { name: "Houston", state: "Texas", country: "United States", lat: 29.76, lng: -95.37 };
const weather = {
  location: { name: "Houston", lat: 29.76, lng: -95.37 },
  weather: { wetBulb: 30.4, temperature: 34.2, humidity: 71.5, timestamp: "2026-09-22T12:00:00Z" },
};

async function run(unit = null, language = "en-US") {
  const dom = new JSDOM(pageHtml(city, { forecastEnabled: false }), {
    url: "https://www.wetbulb35.com/wetbulb-temperature/united-states/texas/houston/",
    runScripts: "outside-only",
  });
  Object.defineProperty(dom.window.navigator, "language", { value: language, configurable: true });
  if (unit) dom.window.localStorage.setItem("wetbulb35.temperatureUnit", unit);
  const requests = [];
  dom.window.fetch = async (url) => {
    requests.push(url);
    return { ok: true, status: 200, json: async () => url.startsWith("/api/weather?") ? weather : [] };
  };
  dom.window.eval(clientRuntimeSource());
  for (let i = 0; i < 20 && dom.window.document.querySelector("[data-weather-wetbulb]")?.textContent === "--"; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return { dom, requests };
}

test("current weather provides Celsius baseline with a unit control, locale default and in-page switch", async () => {
  const { dom, requests } = await run();
  const doc = dom.window.document;
  const widget = doc.querySelector("[data-weather-widget]");
  assert.ok(widget);
  const control = widget.querySelector("[data-temperature-unit-control]");
  assert.ok(control);
  assert.equal(control.value, "F");
  assert.equal(widget.querySelector("[data-weather-wetbulb]").textContent, "86.72°F");
  assert.equal(widget.querySelector("[data-weather-temp]").textContent, "93.56°F");
  assert.equal(widget.querySelector("[data-weather-humidity]").textContent, "71.50%");
  assert.equal(widget.querySelector("[data-weather-wetbulb]").dataset.temperatureC, "30.4");
  const before = requests.length;
  control.value = "C";
  control.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
  assert.equal(widget.querySelector("[data-weather-wetbulb]").textContent, "30.40°C");
  assert.equal(widget.querySelector("[data-weather-temp]").textContent, "34.20°C");
  assert.equal(requests.length, before, "unit switch must not request weather again");
  assert.equal(dom.window.localStorage.getItem("wetbulb35.temperatureUnit"), "C");
  dom.window.close();
});

test("current weather honors a stored Fahrenheit preference on a Celsius-locale visit", async () => {
  const { dom } = await run("F", "fr-FR");
  assert.equal(dom.window.document.querySelector("[data-weather-wetbulb]").textContent, "86.72°F");
  dom.window.close();
});
