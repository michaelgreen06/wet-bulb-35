import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { migrateRequest, WeatherGate } from "../workers/wetbulbwatch-migration-edge.mjs";
import { createHonoPageRenderer } from "../workers/hono-page-renderer.mjs";
import { createHotspotSnapshot } from "../lib/hotspots/snapshot.ts";

const configured = { MIGRATION_CANONICAL_ORIGIN: "https://www.wetbulbwatch.com", MIGRATION_PHASE: "redirect", CANONICAL_ORIGIN: "https://www.wetbulbwatch.com", WEATHER_TURNSTILE_HOSTNAME: "www.wetbulbwatch.com" };
const target = "https://www.wetbulbwatch.com";
const prepare = { ...configured, MIGRATION_PHASE: "prepare" };
function origin(calls, response = () => new Response("served", { status: 200 })) {
  return { fetch(request, env) { calls.push({ url: request.url, method: request.method, hostname: env.WEATHER_TURNSTILE_HOSTNAME }); return response(request); } };
}

test("the cutover entrypoint preserves the existing Durable Object class export", () => {
  assert.equal(typeof WeatherGate, "function");
});

test("old and new API hosts use the real existing Hono/R2 handler, not a 503 guard or weather provider", async () => {
  const at = Date.now();
  const iso = (offset) => new Date(at + offset * 3_600_000).toISOString().replace(".000Z", "Z");
  const validFrom = iso(-1), validTo = iso(23);
  const snapshot = createHotspotSnapshot({ generatedAt: iso(-2), corpusCount: 1,
    discovery: { source: "ECMWF IFS", initialization: iso(-6), steps: [0, 3], marginC: 2, thresholdC: 26, dilationRings: 1, globalLandMaximumC: 31 },
    refinements: [{ candidate: { path: "/wetbulb-temperature/bangladesh/dhaka-division/dhaka/", name: "Dhaka", state: "Dhaka Division", country: "Bangladesh", latitude: 23.7, longitude: 90.4, selectionReason: "discovery", grid: { cellId: "23.75:90.5", latitude: 23.75, longitude: 90.5 } },
      modelCell: { cellId: "23.75:90.5", latitude: 23.75, longitude: 90.5, elevationM: 8 },
      maximumWetBulbC: 30.4, peakTime: iso(2), airTemperatureC: 34.2, dewPointC: 29.1, surfacePressureHpa: 1002, validFrom, validTo }],
  });
  const data = JSON.stringify(snapshot);
  let providerCalls = 0;
  const env = { ...configured, HOTSPOT_FEATURE_MODE: "enabled", HOTSPOT_SNAPSHOTS: { async get(key) {
    assert.equal(key, "inhabited-hotspots/v1/latest.json");
    return { size: Buffer.byteLength(data), async text() { return data; } };
  } }, WEATHER_PROVIDER: { fetch() { providerCalls++; throw new Error("paid provider called"); } } };
  const real = createHonoPageRenderer({ cache: () => null });
  for (const host of ["www.wetbulb35.com", "wetbulb35.com", "www.wetbulbwatch.com"]) {
    const response = await migrateRequest(new Request(`https://${host}/api/inhabited-hotspots`), env, {}, real);
    assert.equal(response.status, 200, host);
    assert.equal((await response.json()).hotspots[0].name, "Dhaka");
  }
  assert.equal(providerCalls, 0);
});

for (const host of ["www.wetbulb35.com", "wetbulb35.com", "wetbulbwatch.com"]) {
  for (const path of ["/", "/wetbulb-temperature/", "/wetbulb-temperature/united-states/texas/houston/"]) {
    test(`${host}${path} redirects to www in one hop without changing path or query`, async () => {
      const calls = [];
      const response = await migrateRequest(new Request(`https://${host}${path}?unit=c&source=archive`), configured, {}, origin(calls));
      assert.equal(response.status, 308);
      assert.equal(response.headers.get("location"), `${target}${path}?unit=c&source=archive`);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.equal(calls.length, 0, "canonical routes do not invoke the origin or a provider");
    });
  }
}

test("real renderer resolves an old slashless city directly to one new slashful URL", async () => {
  const fixture = path.resolve(import.meta.dirname, "fixtures/hono-binding-assets");
  const env = { ...configured, ASSETS: { async fetch(request) {
    const pathname = new URL(request.url).pathname;
    const file = path.join(fixture, pathname);
    return file.startsWith(`${fixture}${path.sep}`) && fs.existsSync(file)
      ? new Response(fs.readFileSync(file)) : new Response("missing", { status: 404 });
  } } };
  const app = createHonoPageRenderer({ cache: () => null });
  for (const host of ["www.wetbulb35.com", "wetbulb35.com", "wetbulbwatch.com"]) {
    const response = await migrateRequest(new Request(`https://${host}/wetbulb-temperature/andorra/encamp/vila?unit=c`), env, {}, app);
    assert.equal(response.status, 308, host);
    assert.equal(response.headers.get("location"), `${target}/wetbulb-temperature/andorra/encamp/vila/?unit=c`);
  }
});

test("HEAD and encoded paths preserve the new origin and the original query", async () => {
  const response = await migrateRequest(new Request("https://wetbulb35.com/wetbulb-temperature/%E2%82%AC/?q=a%2Fb&q=c", { method: "HEAD" }), configured, {}, origin([]));
  assert.equal(response.status, 308);
  assert.equal(response.headers.get("location"), `${target}/wetbulb-temperature/%E2%82%AC/?q=a%2Fb&q=c`);
});

test("slashless and historical aliases collapse to the new canonical URL in one external hop", async () => {
  const calls = [];
  const site = origin(calls, (request) => new Response(null, { status: 308, headers: { location: `${target}/wetbulb-temperature/united-states/texas/houston/?unit=c` } }));
  const response = await migrateRequest(new Request("https://www.wetbulb35.com/wetbulb-temperature/united-states/texas/houston?unit=c"), configured, {}, site);
  assert.equal(response.status, 308);
  assert.equal(response.headers.get("location"), `${target}/wetbulb-temperature/united-states/texas/houston/?unit=c`);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.startsWith(target));
});

test("old-domain API methods and encoded aliases continue to the real site without migration redirects", async () => {
  const calls = [];
  const site = origin(calls);
  for (const host of ["wetbulb35.com", "www.wetbulb35.com"]) {
    for (const path of ["/api/weather?lat=1&lon=2", "/api/forecast", "/api/inhabited-hotspots", "/api/global-grid-hotspots", "/%61pi/weather", "/api%2Fweather", "/%2561pi/weather", "/safe/%252e%252e/api/weather", "/api%3Fweather"]) {
      const response = await migrateRequest(new Request(`https://${host}${path}`), configured, {}, site);
      assert.equal(response.status, 200, path);
      assert.equal(response.headers.get("location"), null, path);
      assert.equal(calls.at(-1).url, `https://${host}${path}`);
      assert.equal(calls.at(-1).hostname, host, "Siteverify must expect exactly this request host");
    }
    const posted = await migrateRequest(new Request(`https://${host}/api/weather`, { method: "POST" }), configured, {}, site);
    assert.equal(posted.status, 200);
  }
});

test("only an explicitly isolated staging binding overrides Siteverify hostname", async () => {
  const calls = [];
  const site = origin(calls);
  const request = new Request("https://www.wetbulb35.com/api/weather?lat=1&lon=2");
  assert.equal((await migrateRequest(request, { ...configured, MIGRATION_STAGING_MODE: "isolated", MIGRATION_STAGING_HOSTNAME: "wetbulbwatch-migration-staging.mgdevstuff.workers.dev" }, {}, site)).status, 200);
  assert.equal(calls.at(-1).hostname, "wetbulbwatch-migration-staging.mgdevstuff.workers.dev");
  assert.equal((await migrateRequest(request, { ...configured, MIGRATION_STAGING_MODE: "isolated", MIGRATION_STAGING_HOSTNAME: "wrong.example" }, {}, site)).status, 200);
  assert.equal(calls.at(-1).hostname, "www.wetbulb35.com");
});

test("new canonical host serves normally, while unknown hosts and bad configs fail closed", async () => {
  const calls = [];
  const site = origin(calls);
  assert.equal((await migrateRequest(new Request(`${target}/api/weather`), configured, {}, site)).status, 200);
  assert.equal(calls.at(-1).hostname, "www.wetbulbwatch.com");
  assert.equal((await migrateRequest(new Request("https://other.example/"), configured, {}, site)).status, 404);
  assert.equal((await migrateRequest(new Request("https://www.wetbulb35.com/"), {}, {}, site)).status, 503);
  assert.equal((await migrateRequest(new Request("https://www.wetbulb35.com/"), { ...configured, CANONICAL_ORIGIN: "https://www.wetbulb35.com" }, {}, site)).status, 503);
});

test("prepare phase serves both websites without permanently redirecting old pages", async () => {
  const calls = [];
  const site = { fetch(request, env) {
    calls.push({ url: request.url, canonical: env.CANONICAL_ORIGIN, hostname: env.WEATHER_TURNSTILE_HOSTNAME });
    return new Response(`<link rel="canonical" href="${env.CANONICAL_ORIGIN}/">`, {
      headers: { "content-type": "text/html; charset=UTF-8", "cache-control": "public, max-age=300" },
    });
  } };
  const old = await migrateRequest(new Request("https://www.wetbulb35.com/?q=old"), prepare, {}, site);
  assert.equal(old.status, 200);
  assert.match(await old.text(), /https:\/\/www\.wetbulb35\.com\//);
  assert.equal(old.headers.get("x-robots-tag"), null);
  assert.equal(calls[0].canonical, "https://www.wetbulb35.com");
  assert.equal(calls[0].hostname, "www.wetbulb35.com");
  const fresh = await migrateRequest(new Request("https://www.wetbulbwatch.com/?q=new"), prepare, {}, site);
  assert.equal(fresh.status, 200);
  assert.match(await fresh.text(), /https:\/\/www\.wetbulbwatch\.com\//);
  assert.equal(fresh.headers.get("x-robots-tag"), "noindex");
  assert.equal(fresh.headers.get("cache-control"), "no-store");
  assert.equal(calls[1].canonical, "https://www.wetbulbwatch.com");
  const newHead = await migrateRequest(new Request("https://www.wetbulbwatch.com/", { method: "HEAD" }), prepare, {}, site);
  assert.equal(newHead.status, 200);
  assert.equal(newHead.headers.get("x-robots-tag"), "noindex");
  assert.equal(await newHead.text(), "");
  assert.equal((await migrateRequest(new Request("https://wetbulb35.com/"), prepare, {}, site)).status, 503,
    "old apex remains on its separate existing Worker in phase one");
  assert.equal((await migrateRequest(new Request("https://wetbulbwatch.com/?q=new"), prepare, {}, site)).headers.get("location"),
    "https://www.wetbulbwatch.com/?q=new");
});

test("prepare phase keeps old sitemap and robots references on the old hostname", async () => {
  const site = { fetch(request) { return new Response(new URL(request.url).pathname === "/robots.txt"
    ? "Sitemap: https://www.wetbulbwatch.com/sitemap.xml\n"
    : "<loc>https://www.wetbulbwatch.com/wetbulb-temperature/</loc>",
  { headers: { "content-type": "text/xml", etag: "stale", "cache-control": "public, max-age=3600" } }); } };
  for (const pathname of ["/robots.txt", "/sitemap.xml", "/sitemaps/locations-000.xml"]) {
    const response = await migrateRequest(new Request(`https://www.wetbulb35.com${pathname}`), prepare, {}, site);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /https:\/\/www\.wetbulb35\.com\//);
    assert.equal(response.headers.get("etag"), null);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("x-robots-tag"), null);
    const head = await migrateRequest(new Request(`https://www.wetbulb35.com${pathname}`, { method: "HEAD" }), prepare, {}, site);
    assert.equal(head.status, 200);
    assert.equal(head.headers.get("etag"), null);
    assert.equal(head.headers.get("cache-control"), "no-store");
    assert.equal(await head.text(), "");
  }
});

test("phase two removes noindex and rolling back to indexed keeps new hostname live", async () => {
  const site = origin([], () => new Response("<html>OK</html>", { headers: { "content-type": "text/html" } }));
  const redirected = await migrateRequest(new Request("https://www.wetbulb35.com/"), { ...configured, MIGRATION_PHASE: "redirect" }, {}, site);
  assert.equal(redirected.status, 308);
  assert.equal(redirected.headers.get("location"), "https://www.wetbulbwatch.com/");
  const canonical = await migrateRequest(new Request("https://www.wetbulbwatch.com/"), { ...configured, MIGRATION_PHASE: "redirect" }, {}, site);
  assert.equal(canonical.status, 200);
  assert.equal(canonical.headers.get("x-robots-tag"), null);
  const rollback = await migrateRequest(new Request("https://www.wetbulbwatch.com/"), { ...configured, MIGRATION_PHASE: "indexed" }, {}, site);
  assert.equal(rollback.status, 200);
  assert.equal(rollback.headers.get("x-robots-tag"), null);
  assert.equal((await migrateRequest(new Request("https://www.wetbulb35.com/"), { ...configured, MIGRATION_PHASE: "invalid" }, {}, site)).status, 503);
});

test("indexable phase is a distinct verified state before old redirects begin", async () => {
  const site = { fetch(request, env) { return new Response(`<link rel="canonical" href="${env.CANONICAL_ORIGIN}/">`,
    { headers: { "content-type": "text/html; charset=UTF-8" } }); } };
  const indexed = { ...configured, MIGRATION_PHASE: "indexed" };
  const newPage = await migrateRequest(new Request("https://www.wetbulbwatch.com/"), indexed, {}, site);
  assert.equal(newPage.status, 200);
  assert.equal(newPage.headers.get("x-robots-tag"), null);
  assert.match(await newPage.text(), /https:\/\/www\.wetbulbwatch\.com\//);
  const oldPage = await migrateRequest(new Request("https://www.wetbulb35.com/"), indexed, {}, site);
  assert.equal(oldPage.status, 200, "old www still serves its own pages");
  assert.match(await oldPage.text(), /https:\/\/www\.wetbulb35\.com\//);
  const newApex = await migrateRequest(new Request("https://wetbulbwatch.com/"), indexed, {}, site);
  assert.equal(newApex.headers.get("location"), "https://www.wetbulbwatch.com/");
  assert.equal((await migrateRequest(new Request("https://wetbulb35.com/"), indexed, {}, site)).status, 503);
});
