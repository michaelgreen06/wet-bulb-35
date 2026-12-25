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

test("home and city headers use the frame's single vertical gap, not a second bottom margin", () => {
  for (const html of [renderHomePage({}), pageHtml(city)]) {
    const document = new JSDOM(html).window.document;
    const frame = document.querySelector("main > .space-y-8");
    const header = frame?.querySelector(":scope > header");
    assert.ok(header, "expected the site header inside the spaced frame");
    assert.equal(header.classList.contains("mb-8"), false, "space-y-8 already separates the header from content");
  }
});
