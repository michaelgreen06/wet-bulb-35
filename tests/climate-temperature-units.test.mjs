import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { JSDOM } from "jsdom";
import { clientRuntimeSource, pageHtml } from "../lib/page-renderer.mjs";

const city = {
  name: "Boulder", resolvedAdmin1Code: "Colorado", resolvedCountryName: "United States",
  latitude: 40.01499, longitude: -105.27055,
  climate: { koppen: null, nasaPower: { monthlyC: [-6.1, 0, 25, ...Array(9).fill(12)], peakMonths: [3] } },
};

test("monthly climate means and peak follow shared stored preference and in-page control", async () => {
  const html = pageHtml(city);
  const baseline = new JSDOM(html).window.document.querySelector('[aria-labelledby="city-climate-context-heading"]');
  assert.equal(baseline.querySelector("tbody tr td").textContent, "-6.1 °C");
  assert.match(baseline.querySelector("p").textContent, /25\.0 °C/);
  const dom = new JSDOM(html, { url: "https://www.wetbulb35.com/", runScripts: "outside-only" });
  dom.window.localStorage.setItem("wetbulb35.temperatureUnit", "F");
  Object.defineProperty(dom.window.navigator, "language", { value: "fr-FR", configurable: true });
  dom.window.fetch = async () => ({ ok: false, status: 503 });
  dom.window.eval(clientRuntimeSource());
  await new Promise((resolve) => setTimeout(resolve, 0));
  const section = dom.window.document.querySelector('[aria-labelledby="city-climate-context-heading"]');
  const values = [...section.querySelectorAll("[data-temperature-c]")];
  assert.equal(values.length, 13);
  assert.equal(section.querySelector("tbody tr td").textContent, "21.0°F");
  assert.match(section.querySelector("p").textContent, /77\.0°F/);
  const control = dom.window.document.querySelector("[data-weather-widget] [data-temperature-unit-control]");
  assert.equal(control.value, "F");
  control.value = "C";
  control.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
  assert.equal(section.querySelector("tbody tr td").textContent, "-6.1°C");
  assert.match(section.querySelector("p").textContent, /25\.0°C/);
  assert.equal(dom.window.localStorage.getItem("wetbulb35.temperatureUnit"), "C");
  dom.window.close();
});

test("Popular-40 climate values use the same shared unit control without replacing source notes", async () => {
  const record = JSON.parse(fs.readFileSync("data/popular-40-enrichment.v1.json", "utf8")).cities[0];
  const [, , countrySlug, stateSlug, outputCitySlug] = record.path.split("/");
  const html = pageHtml({ name: "Buenos Aires", resolvedAdmin1Code: "Buenos Aires F.D.", resolvedCountryName: "Argentina", latitude: -34.61315, longitude: -58.37723, outputCitySlug, countrySlug, stateSlug });
  const dom = new JSDOM(html, { url: "https://www.wetbulb35.com/", runScripts: "outside-only" });
  Object.defineProperty(dom.window.navigator, "language", { value: "en-US", configurable: true });
  dom.window.fetch = async () => ({ ok: false, status: 503 });
  dom.window.eval(clientRuntimeSource());
  await new Promise((resolve) => setTimeout(resolve, 0));
  const section = dom.window.document.querySelector('[aria-labelledby="city-climate-context-heading"]');
  assert.equal(section.querySelectorAll("[data-temperature-c]").length, 13);
  assert.match(section.querySelector("tbody tr td").textContent, /°F$/);
  assert.match(section.innerHTML, /href="#source-note-nasa-power"/);
  assert.match(dom.window.document.querySelector("#source-note-nasa-power").textContent, /NASA POWER/);
  dom.window.close();
});
