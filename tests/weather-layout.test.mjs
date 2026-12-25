import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { pageHtml, renderHomePage } from "../lib/page-renderer.mjs";

const city = {
  name: "Houston",
  resolvedCountryName: "United States",
  resolvedAdmin1Code: "Texas",
  latitude: 29.76,
  longitude: -95.37,
};

test("city weather widget does not repeat the location heading above its reading", () => {
  const cityDoc = new JSDOM(pageHtml(city)).window.document;
  const pageHeading = cityDoc.querySelector("#city-page-heading");
  const weatherHeading = cityDoc.querySelector("[data-weather-location]");
  assert.match(pageHeading.textContent, /Houston/);
  assert.equal(weatherHeading.textContent, "Current weather");
  assert.equal(weatherHeading.tagName, "H2", "weather section retains its heading");
  const homeDoc = new JSDOM(renderHomePage({})).window.document;
  assert.equal(homeDoc.querySelector("[data-weather-location]").textContent, "Choose a location");
});

test("home and city headers use the frame's single vertical gap, not a second bottom margin", () => {
  for (const html of [renderHomePage({}), pageHtml(city)]) {
    const document = new JSDOM(html).window.document;
    const frame = document.querySelector("main > .space-y-8");
    const header = frame?.querySelector(":scope > header");
    assert.ok(header, "expected the site header inside the spaced frame");
    assert.equal(header.classList.contains("mb-8"), false, "space-y-8 already separates the header from content");
  }
});
