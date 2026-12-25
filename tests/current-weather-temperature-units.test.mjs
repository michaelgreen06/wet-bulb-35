import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { clientRuntimeSource, pageHtml } from "../lib/page-renderer.mjs";

const city = { name: "Houston", state: "Texas", country: "United States", lat: 29.76, lng: -95.37 };
const weather = {
  location: { name: "Houston", lat: 29.76, lng: -95.37 },
  weather: { wetBulb: 30.4, temperature: 34.2, humidity: 71.5, timestamp: "2026-09-22T12:00:00Z" },
};

async function run(unit = null, language = "en-US", weatherPayload = weather) {
  const dom = new JSDOM(pageHtml(city, { forecastEnabled: false }), {
    url: "https://www.wetbulb35.com/wetbulb-temperature/united-states/texas/houston/",
    runScripts: "outside-only",
  });
  Object.defineProperty(dom.window.navigator, "language", { value: language, configurable: true });
  if (unit) dom.window.localStorage.setItem("wetbulb35.temperatureUnit", unit);
  const requests = [];
  dom.window.fetch = async (url) => {
    requests.push(url);
    return { ok: true, status: 200, json: async () => url.startsWith("/api/weather?") ? weatherPayload : [] };
  };
  dom.window.eval(clientRuntimeSource());
  for (let i = 0; i < 20 && dom.window.document.querySelector("[data-weather-wetbulb]")?.textContent === "--"; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return { dom, requests };
}

test("current-weather wet bulb is the prominent full-width reading on mobile and desktop", () => {
  const dom = new JSDOM(pageHtml(city, { forecastEnabled: false }));
  const grid = dom.window.document.querySelector("[data-weather-grid]");
  const cards = [...grid.children];
  assert.match(grid.className, /(?:^| )grid-cols-1(?: |$)/, "mobile cards should stack instead of squeezing readings");
  assert.match(grid.className, /(?:^| )sm:grid-cols-2(?: |$)/, "larger screens retain a compact two-column layout");
  assert.match(cards[0].className, /(?:^| )sm:col-span-2(?: |$)/, "wet bulb should span the full grid width");
  assert.ok(cards[0].querySelector("[data-weather-wetbulb]"));
  assert.match(cards[0].querySelector("[data-weather-wetbulb]").className, /(?:^| )text-4xl(?: |$)/);
  assert.ok(cards[1].querySelector("[data-weather-temp]"));
  dom.window.close();
});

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

test("old current-weather observations remain readable but carry a visible stale-data warning", async () => {
  const stale = { ...weather, weather: { ...weather.weather, timestamp: new Date(Date.now() - 60 * 60 * 1000).toISOString() } };
  const { dom, requests } = await run(null, "en-US", stale);
  const widget = dom.window.document.querySelector("[data-weather-widget]");
  assert.equal(widget.querySelector("[data-weather-status]").textContent, "Stale");
  assert.match(widget.querySelector("[data-weather-updated]").textContent, /Data may be out of date/);
  assert.match(widget.querySelector("[data-weather-wetbulb]").textContent, /°F$/);
  assert.equal(requests.filter((url) => url.startsWith("/api/weather?")).length, 1);
  dom.window.close();
});

test("unknown observation timestamp is not presented as live or as an invalid date", async () => {
  const unknown = { ...weather, weather: { ...weather.weather, timestamp: "not-a-timestamp" } };
  const { dom } = await run(null, "en-US", unknown);
  const widget = dom.window.document.querySelector("[data-weather-widget]");
  assert.equal(widget.querySelector("[data-weather-status]").textContent, "Stale");
  assert.match(widget.querySelector("[data-weather-updated]").textContent, /Update time unknown/);
  assert.doesNotMatch(widget.querySelector("[data-weather-updated]").textContent, /Invalid Date/);
  dom.window.close();
});

test("future-dated current-weather observations are not presented as live", async () => {
  const future = { ...weather, weather: { ...weather.weather, timestamp: new Date(Date.now() + 60 * 60 * 1000).toISOString() } };
  const { dom, requests } = await run(null, "en-US", future);
  const widget = dom.window.document.querySelector("[data-weather-widget]");
  assert.equal(widget.querySelector("[data-weather-status]").textContent, "Stale");
  assert.match(widget.querySelector("[data-weather-updated]").textContent, /Observation time appears incorrect/);
  assert.equal(requests.filter((url) => url.startsWith("/api/weather?")).length, 1);
  dom.window.close();
});

test("recent current-weather observations do not display a stale-data warning", async () => {
  const recent = { ...weather, weather: { ...weather.weather, timestamp: new Date().toISOString() } };
  const { dom } = await run(null, "en-US", recent);
  const widget = dom.window.document.querySelector("[data-weather-widget]");
  assert.equal(widget.querySelector("[data-weather-status]").textContent, "Live");
  assert.equal(widget.querySelector("[data-weather-location]").textContent, "Current weather", "initial city fetch must not restore the repeated location heading");
  assert.doesNotMatch(widget.querySelector("[data-weather-updated]").textContent, /out of date/);
  dom.window.close();
});

test("failed current-weather request replaces the misleading loading message with an error state", async () => {
  const dom = new JSDOM(pageHtml(city, { forecastEnabled: false }), {
    url: "https://www.wetbulb35.com/wetbulb-temperature/united-states/texas/houston/",
    runScripts: "outside-only",
  });
  let requests = 0;
  dom.window.fetch = async (url) => {
    if (url.startsWith("/api/weather?")) requests++;
    return { ok: false, status: 503, json: async () => ({ error: "unavailable" }) };
  };
  dom.window.eval(clientRuntimeSource());
  const widget = dom.window.document.querySelector("[data-weather-widget]");
  for (let i = 0; i < 20 && widget.querySelector("[data-weather-status]").textContent !== "Unavailable"; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  assert.equal(widget.querySelector("[data-weather-status]").textContent, "Unavailable");
  assert.equal(widget.querySelector("[data-weather-grid]").hidden, true);
  assert.equal(widget.querySelector("[data-weather-error]").hidden, false);
  assert.equal(widget.querySelector("[data-weather-status]").classList.contains("sr-only"), true,
    "the visible error replaces the loading label");
  assert.match(widget.querySelector("[data-weather-error]").textContent, /Failed to refresh weather data/);
  assert.equal(widget.querySelector("[data-weather-updated]").textContent, "Weather unavailable");
  assert.equal(requests, 1, "failure presentation must not trigger another provider request");
  dom.window.close();
});

test("non-finite current-weather readings show an unavailable state instead of NaN or Infinity", async () => {
  for (const reading of [{ humidity: null }, { wetBulb: Infinity }, { temperature: NaN }]) {
    const invalid = { ...weather, weather: { ...weather.weather, ...reading, timestamp: new Date().toISOString() } };
    const { dom, requests } = await run(null, "en-US", invalid);
    const widget = dom.window.document.querySelector("[data-weather-widget]");
    for (let i = 0; i < 20 && widget.querySelector("[data-weather-status]").textContent !== "Unavailable"; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    assert.equal(widget.querySelector("[data-weather-status]").textContent, "Unavailable");
    assert.equal(widget.querySelector("[data-weather-grid]").hidden, true);
    assert.equal(widget.querySelector("[data-weather-error]").hidden, false);
    assert.match(widget.querySelector("[data-weather-error]").textContent, /Failed to refresh weather data/);
    assert.equal(requests.filter((url) => url.startsWith("/api/weather?")).length, 1);
    dom.window.close();
  }
});

test("waiting for location permission shows progress and cannot reveal an older pending weather response", async () => {
  const dom = new JSDOM(pageHtml({ ...city, latitude: 29.76, longitude: -95.37 }, { forecastEnabled: false }), {
    url: "https://www.wetbulb35.com/wetbulb-temperature/united-states/texas/houston/",
    runScripts: "outside-only",
  });
  const { window } = dom;
  let finishInitial;
  window.fetch = async (url) => url.startsWith("/api/weather?")
    ? new Promise((resolve) => { finishInitial = resolve; })
    : { ok: true, status: 200, json: async () => [] };
  window.navigator.geolocation = { getCurrentPosition() {} }; // Permission prompt remains open.
  window.eval(clientRuntimeSource());
  const widget = window.document.querySelector("[data-weather-widget]");
  assert.equal(typeof finishInitial, "function");
  window.document.querySelector("[data-current-location]").click();
  assert.equal(widget.querySelector("[data-weather-grid]").hidden, true);
  assert.equal(widget.querySelector("[data-weather-status]").textContent, "Finding your location…");
  assert.equal(widget.querySelector("[data-weather-status]").classList.contains("sr-only"), false);
  finishInitial({ ok: true, status: 200, json: async () => weather });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(widget.querySelector("[data-weather-status]").textContent, "Finding your location…");
  assert.equal(widget.querySelector("[data-weather-grid]").hidden, true);
  dom.window.close();
});

test("late initial weather cannot replace a newer current-location reading", async () => {
  const dom = new JSDOM(pageHtml({ ...city, latitude: 29.76, longitude: -95.37 }, { forecastEnabled: false }), {
    url: "https://www.wetbulb35.com/wetbulb-temperature/united-states/texas/houston/",
    runScripts: "outside-only",
  });
  const { window } = dom;
  let finishInitial;
  let initialRequested = false;
  window.navigator.geolocation = {
    getCurrentPosition(onSuccess) { onSuccess({ coords: { latitude: 30, longitude: -97 } }); },
  };
  window.fetch = async (url) => {
    if (url.startsWith("/api/weather?lat=29.76")) {
      initialRequested = true;
      return new Promise((resolve) => { finishInitial = resolve; });
    }
    if (url.startsWith("/api/weather?lat=30")) {
      return { ok: true, status: 200, json: async () => ({
        ...weather, location: { name: "New location", lat: 30, lng: -97 },
        weather: { ...weather.weather, wetBulb: 32, timestamp: new Date().toISOString() },
      }) };
    }
    return { ok: true, status: 200, json: async () => [] };
  };
  window.eval(clientRuntimeSource());
  assert.equal(initialRequested, true);
  window.document.querySelector("[data-current-location]").click();
  const widget = window.document.querySelector("[data-weather-widget]");
  for (let i = 0; i < 20 && widget.querySelector("[data-weather-status]").textContent !== "Live"; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  assert.equal(widget.querySelector("[data-weather-location]").textContent, "Current Location");
  finishInitial({ ok: true, status: 200, json: async () => weather });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(widget.querySelector("[data-weather-location]").textContent, "Current Location");
  assert.equal(widget.querySelector("[data-weather-wetbulb]").dataset.temperatureC, "32");
  dom.window.close();
});

test("server-rendered weather hides placeholder cards until the first reading arrives", () => {
  const doc = new JSDOM(pageHtml({ ...city, latitude: 29.76, longitude: -95.37 }, { forecastEnabled: false })).window.document;
  const widget = doc.querySelector("[data-weather-widget]");
  assert.equal(widget.querySelector("[data-weather-grid]").hidden, true);
  assert.equal(widget.querySelector("[data-weather-status]").classList.contains("sr-only"), false);
  assert.equal(widget.querySelector("[data-weather-status]").textContent, "Loading weather…");
});

test("weather loading and failures expose distinct accessible announcements", () => {
  const dom = new JSDOM(pageHtml(city, { forecastEnabled: false }));
  const widget = dom.window.document.querySelector("[data-weather-widget]");
  assert.equal(widget.querySelector("[data-weather-status]").getAttribute("role"), "status");
  assert.equal(widget.querySelector("[data-weather-error]").getAttribute("role"), "alert");
  assert.equal(widget.querySelector("[data-weather-error]").hidden, true);
  dom.window.close();
});

test("weather lookup starts with location guidance instead of blank reading cards", () => {
  const doc = new JSDOM(pageHtml(city, { forecastEnabled: false })).window.document;
  const widget = doc.querySelector("[data-weather-widget]");
  assert.equal(widget.querySelector("[data-weather-grid]").hidden, true);
  assert.equal(widget.querySelector("[data-weather-status]").classList.contains("sr-only"), false);
  assert.match(widget.querySelector("[data-weather-status]").textContent, /Search or use your current location/);
});

test("late geolocation failure cannot hide a newer successful current-location reading", async () => {
  const { dom } = await run();
  const { window } = dom;
  const widget = window.document.querySelector("[data-weather-widget]");
  let rejectFirst;
  let geolocationCalls = 0;
  window.navigator.geolocation = {
    getCurrentPosition(onSuccess, onError) {
      geolocationCalls++;
      if (geolocationCalls === 1) rejectFirst = onError;
      else onSuccess({ coords: { latitude: 30, longitude: -97 } });
    },
  };
  window.fetch = async (url) => ({
    ok: true, status: 200,
    json: async () => url.startsWith("/api/weather?") ? {
      ...weather,
      location: { name: "Current Location", lat: 30, lng: -97 },
      weather: { ...weather.weather, timestamp: new Date().toISOString() },
    } : [],
  });
  const button = window.document.querySelector("[data-current-location]");
  button.click();
  button.click();
  for (let i = 0; i < 20 && widget.querySelector("[data-weather-status]").textContent !== "Live"; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  assert.equal(widget.querySelector("[data-weather-location]").textContent, "Current Location");
  rejectFirst({ code: 1 });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(widget.querySelector("[data-weather-status]").textContent, "Live");
  assert.equal(widget.querySelector("[data-weather-grid]").hidden, false);
  assert.equal(widget.querySelector("[data-weather-error]").hidden, true);
  dom.window.close();
});

test("changing location hides the previous reading while new weather is loading", async () => {
  const { dom } = await run();
  const { window } = dom;
  const widget = window.document.querySelector("[data-weather-widget]");
  let finishRequest;
  let requests = 0;
  window.navigator.geolocation = {
    getCurrentPosition(onSuccess) { onSuccess({ coords: { latitude: 30, longitude: -97 } }); },
  };
  window.fetch = async (url) => {
    if (url.startsWith("/api/weather?")) {
      requests++;
      return new Promise((resolve) => { finishRequest = resolve; });
    }
    return { ok: true, status: 200, json: async () => [] };
  };
  window.document.querySelector("[data-current-location]").click();
  for (let i = 0; i < 20 && requests === 0; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  assert.equal(widget.querySelector("[data-weather-status]").textContent, "Loading");
  assert.equal(widget.querySelector("[data-weather-grid]").hidden, true, "old location's weather must not appear as current while the next request is in flight");
  assert.equal(widget.querySelector("[data-weather-status]").classList.contains("sr-only"), false,
    "loading must remain visible when the reading grid (including its updated text) is hidden");
  assert.equal(requests, 1);
  finishRequest({ ok: true, status: 200, json: async () => ({ ...weather, location: { name: "Current Location", lat: 30, lng: -97 } }) });
  for (let i = 0; i < 20 && widget.querySelector("[data-weather-grid]").hidden; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  assert.equal(widget.querySelector("[data-weather-grid]").hidden, false);
  assert.equal(widget.querySelector("[data-weather-location]").textContent, "Current Location");
  assert.equal(widget.querySelector("[data-weather-status]").classList.contains("sr-only"), true,
    "the loading label should disappear after the reading arrives");
  dom.window.close();
});

test("current weather honors a stored Fahrenheit preference on a Celsius-locale visit", async () => {
  const { dom } = await run("F", "fr-FR");
  assert.equal(dom.window.document.querySelector("[data-weather-wetbulb]").textContent, "86.72°F");
  dom.window.close();
});
