import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { clientRuntimeSource } from "../lib/page-renderer.mjs";

async function searchPage(placesApiKey = "", index = null) {
  const dom = new JSDOM('<form data-search-form><input data-search-input><button type="submit">Search</button><p class="sr-only" data-search-status></p></form>', {
    runScripts: "outside-only", url: "https://www.wetbulb35.com/",
  });
  dom.window.fetch = async () => ({ ok: true, json: async () => index ?? [
    { label: "Houston, British Columbia, Canada", url: "#canada" },
    { label: "Houston, Missouri, United States", url: "#missouri" },
    { label: "Houston, Texas, United States", url: "#texas" },
    { label: "Albany, Western Australia, Australia", url: "#australia" },
    { label: "Albany, New York, United States", url: "#new-york" },
    { label: "Portland, Victoria, Australia", url: "#victoria" },
    { label: "Portland, Oregon, United States", url: "#oregon" },
    { label: "Portland, Maine, United States", url: "#maine" },
  ] });
  dom.window.eval(clientRuntimeSource({ placesApiKey }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  return dom;
}

test("conflicting exact directory labels never select an arbitrary URL", async () => {
  const index = [
    { label: "Houston, Texas, United States", url: "#texas-one" },
    { label: "Houston, Texas, United States", url: "#texas-two" },
  ];
  for (const query of ["Houston, Texas, United States", "Houston, TX", "Houston"]) {
    for (const viaButton of [false, true]) {
      const dom = await searchPage("", index);
      try {
        dom.window.document.querySelector("input").value = query;
        if (viaButton) dom.window.document.querySelector("button").click();
        else dom.window.document.querySelector("form").dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
        assert.equal(dom.window.location.hash, "", query);
        assert.match(dom.window.document.querySelector("[data-search-status]").textContent, /multiple locations/i);
      } finally { dom.window.close(); }
    }
  }
});

test("identical directory rows for the same URL still resolve", async () => {
  const index = [
    { label: "Houston, Texas, United States", url: "#texas" },
    { label: "Houston, Texas, United States", url: "#texas" },
  ];
  const dom = await searchPage("", index);
  try {
    dom.window.document.querySelector("input").value = "Houston, TX";
    dom.window.document.querySelector("button").click();
    assert.equal(dom.window.location.hash, "#texas");
  } finally { dom.window.close(); }
});

test("bare Houston prioritizes Texas regardless of directory ordering", async () => {
  for (const viaButton of [false, true]) {
    const dom = await searchPage();
    try {
      const input = dom.window.document.querySelector("[data-search-input]");
      input.value = "Houston";
      if (viaButton) dom.window.document.querySelector("button").click();
      else dom.window.document.querySelector("form").dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
      assert.equal(dom.window.location.hash, "#texas");
    } finally { dom.window.close(); }
  }
});

test("US state abbreviations resolve exact city/state/country, not the first same-name result", async () => {
  for (const [query, expected] of [["Albany, NY", "#new-york"], ["Portland, OR", "#oregon"]]) {
    for (const viaButton of [false, true]) {
      const dom = await searchPage();
      try {
        dom.window.document.querySelector("[data-search-input]").value = query;
        if (viaButton) dom.window.document.querySelector("button").click();
        else dom.window.document.querySelector("form").dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
        assert.equal(dom.window.location.hash, expected, query);
      } finally { dom.window.close(); }
    }
  }
});

test("international city/country queries match full label components, not a contiguous substring", async () => {
  for (const [query, expected] of [["Albany, Australia", "#australia"], ["Portland, Australia", "#victoria"]]) {
    for (const viaButton of [false, true]) {
      const dom = await searchPage();
      try {
        dom.window.document.querySelector("[data-search-input]").value = query;
        if (viaButton) dom.window.document.querySelector("button").click();
        else dom.window.document.querySelector("form").dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
        assert.equal(dom.window.location.hash, expected, query);
      } finally { dom.window.close(); }
    }
  }
});

test("city and country search does not arbitrarily choose between same-name cities in that country", async () => {
  for (const viaButton of [false, true]) {
    const dom = await searchPage();
    try {
      dom.window.document.querySelector("[data-search-input]").value = "Portland, United States";
      if (viaButton) dom.window.document.querySelector("button").click();
      else dom.window.document.querySelector("form").dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
      assert.equal(dom.window.location.hash, "");
      const status = dom.window.document.querySelector("[data-search-status]");
      assert.match(status.textContent, /specify.*state or country/i);
      assert.equal(status.classList.contains("sr-only"), false);
    } finally { dom.window.close(); }
  }
});

test("ambiguous bare city names ask for a region rather than selecting directory order", async () => {
  for (const query of ["Albany", "Portland"]) {
    for (const viaButton of [false, true]) {
      const dom = await searchPage();
      try {
        dom.window.document.querySelector("[data-search-input]").value = query;
        if (viaButton) dom.window.document.querySelector("button").click();
        else dom.window.document.querySelector("form").dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
        assert.equal(dom.window.location.hash, "", query);
        const searchStatus = dom.window.document.querySelector("[data-search-status]");
        assert.match(searchStatus.textContent, /specify.*state or country/i);
        assert.equal(searchStatus.classList.contains("sr-only"), false, "ambiguity guidance should be visible");
      } finally { dom.window.close(); }
    }
  }
});

test("search feedback is announced and actionable errors stay visible", async () => {
  for (const query of ["", "Not a real city 12345", "Portland, United States"]) {
    const dom = await searchPage();
    try {
      const input = dom.window.document.querySelector("[data-search-input]");
      const status = dom.window.document.querySelector("[data-search-status]");
      input.value = query;
      dom.window.document.querySelector("form").dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
      assert.equal(status.getAttribute("role"), "status");
      assert.equal(status.getAttribute("aria-live"), "polite");
      assert.equal(status.classList.contains("sr-only"), false, query);
      assert.ok(status.textContent.length > 0, query);
      input.value = "Houston, TX";
      input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
      assert.equal(status.textContent, "", "old feedback should clear when the query changes");
      assert.equal(status.classList.contains("sr-only"), true);
    } finally { dom.window.close(); }
  }
});

test("late Places readiness does not erase visible static-search guidance", async () => {
  const dom = await searchPage("test-public-key");
  try {
    const input = dom.window.document.querySelector("[data-search-input]");
    const status = dom.window.document.querySelector("[data-search-status]");
    input.dispatchEvent(new dom.window.Event("focus"));
    input.value = "Portland, United States";
    dom.window.document.querySelector("form").dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
    assert.match(status.textContent, /specify.*state or country/i);
    dom.window.google = { maps: { places: { Autocomplete: class { addListener() {} } } } };
    dom.window.__wetBulbGooglePlacesReady();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.match(status.textContent, /specify.*state or country/i);
    assert.equal(status.classList.contains("sr-only"), false);
  } finally { dom.window.close(); }
});

test("Places SDK can retry after a transient script load failure without losing static search", async () => {
  const dom = await searchPage("test-public-key");
  try {
    const input = dom.window.document.querySelector("[data-search-input]");
    input.dispatchEvent(new dom.window.Event("focus"));
    const firstScript = dom.window.document.getElementById("google-maps-places-sdk");
    assert.ok(firstScript);
    firstScript.dispatchEvent(new dom.window.Event("error"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    input.value = "Houston, TX";
    dom.window.document.querySelector("button").click();
    assert.equal(dom.window.location.hash, "#texas", "directory search stays functional");

    input.dispatchEvent(new dom.window.Event("focus"));
    const retryScript = dom.window.document.getElementById("google-maps-places-sdk");
    assert.ok(retryScript, "retry should insert a script");
    assert.notEqual(retryScript, firstScript, "retry must replace the failed script");
    dom.window.google = { maps: { places: { Autocomplete: class { addListener() {} } } } };
    dom.window.__wetBulbGooglePlacesReady();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.match(dom.window.document.querySelector("[data-search-status]").textContent, /ready/i);
  } finally { dom.window.close(); }
});

test("failed search-index load keeps Enter and button submissions on-page with visible retry guidance", async () => {
  for (const failure of ["http", "network"]) {
    for (const viaButton of [false, true]) {
      const dom = new JSDOM('<form data-search-form><input data-search-input><button type="submit">Search</button><p class="sr-only" data-search-status></p></form>', {
        runScripts: "outside-only", url: "https://www.wetbulb35.com/",
      });
      try {
        dom.window.fetch = async () => {
          if (failure === "network") throw new Error("offline");
          return { ok: false, status: 503 };
        };
        dom.window.eval(clientRuntimeSource());
        await new Promise((resolve) => setTimeout(resolve, 0));
        dom.window.document.querySelector("input").value = "Houston, TX";
        const form = dom.window.document.querySelector("form");
        if (viaButton) dom.window.document.querySelector("button").click();
        else assert.equal(form.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })), false);
        const status = dom.window.document.querySelector("[data-search-status]");
        assert.match(status.textContent, /directory.*unavailable.*try again/i);
        assert.equal(status.classList.contains("sr-only"), false);
        assert.equal(dom.window.location.pathname, "/");
      } finally { dom.window.close(); }
    }
  }
});

test("Houston, TX resolves to the Texas city on Enter and Search button", async () => {
  for (const viaButton of [false, true]) {
    const dom = await searchPage();
    try {
      const input = dom.window.document.querySelector("[data-search-input]");
      input.value = "Houston, TX";
      if (viaButton) dom.window.document.querySelector("button").click();
      else dom.window.document.querySelector("form").dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
      assert.equal(dom.window.location.hash, "#texas");
    } finally { dom.window.close(); }
  }
});
