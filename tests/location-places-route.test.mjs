import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { clientRuntimeSource } from "../lib/page-renderer.mjs";

async function selectedPlace(place, { submitDuringSelection = false, index = null } = {}) {
  const dom = new JSDOM('<form data-search-form><input data-search-input><button type="submit">Search</button><p class="sr-only" data-search-status></p></form><div data-weather-widget data-lat="" data-lon=""><p data-weather-status></p><p data-weather-updated></p><p data-weather-error hidden></p></div>', {
    runScripts: "outside-only", url: "https://www.wetbulb35.com/",
  });
  const requests = [];
  let selection;
  dom.window.fetch = async (url) => {
    requests.push(url);
    if (url === "/assets/locations.json") return { ok: true, json: async () => index ?? [
      { label: "Houston, British Columbia, Canada", url: "#canada" },
      { label: "Houston, Texas, United States", url: "#texas" },
    ] };
    return { status: 204, ok: true };
  };
  dom.window.google = { maps: { places: { Autocomplete: class {
    getPlace() { return place; }
    addListener(event, callback) { if (event === "place_changed") selection = callback; }
  } } } };
  dom.window.eval(clientRuntimeSource({ placesApiKey: "public-test-key" }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  dom.window.document.querySelector("input").dispatchEvent(new dom.window.Event("focus"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(typeof selection, "function");
  const selecting = selection();
  if (submitDuringSelection) {
    const input = dom.window.document.querySelector("input");
    input.value = "Houston";
    dom.window.document.querySelector("form").dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
    assert.equal(dom.window.location.hash, "", "submit must not navigate before Places resolves");
  }
  await selecting;
  return { dom, requests };
}

const component = (long_name, type) => ({ long_name, types: [type] });

test("Places Houston TX selection goes to its permanent city URL without a weather API call", async () => {
  const { dom, requests } = await selectedPlace({
    name: "Houston", formatted_address: "Houston, TX, USA",
    address_components: [component("Houston", "locality"), component("Texas", "administrative_area_level_1"), component("United States", "country")],
    geometry: { location: { lat: () => 29.76, lng: () => -95.37 } },
  });
  try {
    assert.equal(dom.window.location.hash, "#texas");
    assert.deepEqual(requests, ["/assets/locations.json"]);
  } finally { dom.window.close(); }
});

test("Enter immediately after a Places selection cannot route to an unrelated static city", async () => {
  const { dom, requests } = await selectedPlace({
    name: "Houston", formatted_address: "Houston, Missouri, USA",
    address_components: [component("Houston", "locality"), component("Missouri", "administrative_area_level_1"), component("United States", "country")],
    geometry: { location: { lat: () => 37, lng: () => -92 } },
  }, { submitDuringSelection: true });
  try {
    assert.equal(dom.window.location.hash, "");
    assert.equal(requests.filter((url) => url.startsWith("/api/weather?")).length, 1);
  } finally { dom.window.close(); }
});

test("Places selection absent from directory keeps the in-place weather fallback", async () => {
  const { dom, requests } = await selectedPlace({
    name: "Elsewhere", formatted_address: "Elsewhere, Texas, United States",
    address_components: [component("Elsewhere", "locality"), component("Texas", "administrative_area_level_1"), component("United States", "country")],
    geometry: { location: { lat: () => 30, lng: () => -96 } },
  });
  try {
    assert.equal(dom.window.location.hash, "");
    assert.equal(dom.window.document.querySelector("[data-weather-widget]").dataset.location, "Elsewhere, Texas, United States");
    assert.equal(requests.filter((url) => url.startsWith("/api/weather?")).length, 1);
  } finally { dom.window.close(); }
});

test("Places Houston in another region never routes to Texas", async () => {
  const { dom, requests } = await selectedPlace({
    name: "Houston", formatted_address: "Houston, Missouri, USA",
    address_components: [component("Houston", "locality"), component("Missouri", "administrative_area_level_1"), component("United States", "country")],
    geometry: { location: { lat: () => 37, lng: () => -92 } },
  });
  try {
    assert.equal(dom.window.location.hash, "");
    assert.equal(requests.filter((url) => url.startsWith("/api/weather?")).length, 1);
  } finally { dom.window.close(); }
});

test("Places selection without coordinates exposes actionable guidance and permits a fresh static search", async () => {
  const { dom, requests } = await selectedPlace({ name: "Unknown", formatted_address: "Unknown" });
  try {
    const input = dom.window.document.querySelector("input");
    const status = dom.window.document.querySelector("[data-search-status]");
    assert.match(status.textContent, /choose a suggested city/i);
    assert.equal(status.classList.contains("sr-only"), false);
    assert.equal(input.dataset.placesSelected, undefined);
    input.value = "Houston, TX";
    input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    dom.window.document.querySelector("button").click();
    assert.equal(dom.window.location.hash, "#texas");
    assert.deepEqual(requests, ["/assets/locations.json"]);
  } finally { dom.window.close(); }
});

test("Places selection never chooses an arbitrary permanent route for conflicting exact labels", async () => {
  const place = {
    name: "Houston", formatted_address: "Houston, TX, USA",
    address_components: [component("Houston", "locality"), component("Texas", "administrative_area_level_1"), component("United States", "country")],
    geometry: { location: { lat: () => 29.76, lng: () => -95.37 } },
  };
  for (const urls of [["#first", "#second"], ["#same", "#same"]]) {
    const index = urls.map((url) => ({ label: "Houston, Texas, United States", url }));
    const { dom, requests } = await selectedPlace(place, { index });
    try {
      assert.equal(dom.window.location.hash, urls[0] === urls[1] ? "#same" : "");
      assert.equal(requests.filter((url) => url.startsWith("/api/weather?")).length, urls[0] === urls[1] ? 0 : 1);
    } finally { dom.window.close(); }
  }
});
