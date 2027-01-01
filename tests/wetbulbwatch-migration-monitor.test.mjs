import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { checkMigration, checkBindings } from "../scripts/monitor-wetbulbwatch-migration.mjs";

const next = "https://www.wetbulbwatch.com";
const old = "https://www.wetbulb35.com";
const city = "/wetbulb-temperature/united-states/texas/houston/";
const build = ({ broken = false } = {}) => {
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push([url, options]);
    assert.equal(options.redirect, "manual", "monitor must never follow a redirect");
    const path = new URL(url).pathname;
    const host = new URL(url).hostname;
    if (host === "www.wetbulbwatch.com" && ["/", city].includes(path)) return new Response(`<link rel="canonical" href="${next}${path}">`);
    if (host === "www.wetbulbwatch.com" && path === "/robots.txt") return new Response(`Sitemap: ${next}/sitemap.xml`);
    if (host === "www.wetbulbwatch.com" && path === "/sitemap.xml") return new Response(`<loc>${next}/sitemaps/sitemap-main.xml</loc>`);
    if (host === "www.wetbulbwatch.com" && path === "/api/inhabited-hotspots") return new Response(JSON.stringify({ schemaVersion: 1, hotspots: [{ rank: 1 }], validTo: "2099-01-01T00:00:00Z" }), { headers: { "content-type": "application/json" } });
    if (host === "www.wetbulb35.com" && path === "/api/inhabited-hotspots") return new Response(JSON.stringify({ schemaVersion: 1, hotspots: [{ rank: 1 }], validTo: "2099-01-01T00:00:00Z" }), { headers: { "content-type": "application/json" } });
    if (host === "www.wetbulb35.com" && path === "/api/global-grid-hotspots") return new Response(JSON.stringify({ schemaVersion: 1, hotspots: [{ rank: 1 }], validTo: "2099-01-01T00:00:00Z" }), { headers: { "content-type": "application/json" } });
    if (["www.wetbulb35.com", "wetbulb35.com", "wetbulbwatch.com"].includes(host)) {
      const canonicalPath = path.endsWith("/houston") ? city : path;
      return new Response(null, { status: broken && host === "wetbulb35.com" ? 302 : 308,
        headers: { location: `${next}${canonicalPath}${new URL(url).search}` } });
    }
    return new Response("not found", { status: 404 });
  };
  return { fetchImpl, requests };
};

test("read-only monitor verifies both old APIs, canonical pages, sitemap and one-hop redirects", async () => {
  const { fetchImpl, requests } = build();
  const result = await checkMigration({ fetchImpl });
  assert.equal(result.ok, true, result.failures.join(", "));
  assert.equal(result.failures.length, 0);
  assert.ok(requests.some(([url]) => url === `${old}/api/inhabited-hotspots`));
  assert.ok(requests.some(([url]) => url === `${old}/api/global-grid-hotspots`));
  assert.ok(requests.every(([url, options]) => !url.includes("/api/weather") && !url.includes("/api/forecast") && options.method === "GET" && options.headers["User-Agent"] === "WetBulbWatch-Migration-Monitor/1.0"));
});

test("broken apex redirect fails closed without any rollback call", async () => {
  const { fetchImpl } = build({ broken: true });
  const result = await checkMigration({ fetchImpl });
  assert.equal(result.ok, false);
  assert.ok(result.failures.some((x) => x.startsWith("redirect:wetbulb35.com:")));
});

test("control-plane check requires all four certified bindings on the same active version", async () => {
  const domains = ["www.wetbulb35.com", "wetbulb35.com", "www.wetbulbwatch.com", "wetbulbwatch.com"]
    .map((hostname) => ({ hostname, service: "wetbulb35-weather-production", environment: "production", enabled: true, cert_id: "cert" }));
  const fetchImpl = async (url, options) => {
    assert.ok(options.headers.Authorization.startsWith("Bearer "));
    return Response.json({ success: true, result: url.endsWith("/workers/domains") ? domains : { deployments: [{ created_on: "2027-01-01T00:00:00Z", versions: [{ version_id: "version-1", percentage: 100 }] }] } });
  };
  assert.equal((await checkBindings({ fetchImpl, token: "test-token", accountId: "test-account", expectedVersion: "version-1" })).ok, true);
  domains.pop();
  assert.equal((await checkBindings({ fetchImpl, token: "test-token", accountId: "test-account", expectedVersion: "version-1" })).ok, false);
});

test("scheduled monitor stays disabled until explicit operator enable and never invokes rollback", () => {
  const workflow = fs.readFileSync(path.resolve(import.meta.dirname, "../.github/workflows/wetbulbwatch-migration-monitor.yml"), "utf8");
  assert.match(workflow, /WETBULBWATCH_MIGRATION_MONITOR_ENABLED == 'true'/);
  assert.doesNotMatch(workflow, /rollback|wrangler deploy|r2 object put/i);
  const oldWorkflow = fs.readFileSync(path.resolve(import.meta.dirname, "../.github/workflows/production-release-monitor.yml"), "utf8");
  assert.match(oldWorkflow, /WETBULBWATCH_MIGRATION_MONITOR_ENABLED != 'true'/);
});
