import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { clientRuntimeSource } from "../lib/page-renderer.mjs";

async function searchPage() {
  const dom = new JSDOM('<form data-search-form><input data-search-input><button type="submit">Search</button><p class="sr-only" data-search-status></p></form>', {
    runScripts: "outside-only", url: "https://www.wetbulb35.com/",
  });
  dom.window.fetch = async () => ({ ok: true, json: async () => [
    { label: "Houston, British Columbia, Canada", url: "#canada" },
    { label: "Houston, Missouri, United States", url: "#missouri" },
    { label: "Houston, Texas, United States", url: "#texas" },
    { label: "Albany, Western Australia, Australia", url: "#australia" },
    { label: "Albany, New York, United States", url: "#new-york" },
    { label: "Portland, Victoria, Australia", url: "#victoria" },
    { label: "Portland, Oregon, United States", url: "#oregon" },
    { label: "Portland, Maine, United States", url: "#maine" },
  ] });
  dom.window.eval(clientRuntimeSource({ placesApiKey: "" }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  return dom;
}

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
