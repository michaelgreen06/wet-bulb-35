import assert from "node:assert/strict";
import test from "node:test";
import staging, { WeatherGate } from "../workers/wetbulbwatch-migration-staging.mjs";

const root = "https://wetbulbwatch-migration-staging.mgdevstuff.workers.dev";
const env = { MIGRATION_STAGING_MODE: "isolated", MIGRATION_STAGING_HOSTNAME: "wetbulbwatch-migration-staging.mgdevstuff.workers.dev",
  CANONICAL_ORIGIN: "https://www.wetbulbwatch.com", MIGRATION_CANONICAL_ORIGIN: "https://www.wetbulbwatch.com",
  ASSETS: { async fetch() { return new Response("missing", { status: 404 }); } } };

test("staging cannot be used without both isolated mode and its Worker hostname", async () => {
  assert.equal(typeof WeatherGate, "function");
  for (const [url, settings] of [[root, { ...env, MIGRATION_STAGING_MODE: "" }],
    [root, { ...env, MIGRATION_STAGING_HOSTNAME: "bad.example" }],
    ["https://www.wetbulb35.com/", env]]) {
    assert.equal((await staging.fetch(new Request(url), settings, {})).status, 404);
  }
});

test("synthetic old hosts redirect once while the Worker itself cannot redirect to production implicitly", async () => {
  for (const host of ["www.wetbulb35.com", "wetbulb35.com", "wetbulbwatch.com"]) {
    const response = await staging.fetch(new Request(`${root}/wetbulb-temperature/andorra/encamp/vila/?unit=c`,
      { headers: { "X-Migration-Test-Host": host } }), env, {});
    assert.equal(response.status, 308);
    assert.equal(response.headers.get("location"), "https://www.wetbulbwatch.com/wetbulb-temperature/andorra/encamp/vila/?unit=c");
  }
  assert.equal((await staging.fetch(new Request(root, { headers: { "X-Migration-Test-Host": "evil.example" } }), env, {})).status, 404);
});

test("the protected staging Worker forwards old-host hotspot APIs to the isolated R2 binding", async () => {
  const source = { ...env, HOTSPOT_FEATURE_MODE: "enabled", HOTSPOT_SNAPSHOTS: { async get(key) {
    assert.equal(key, "inhabited-hotspots/v1/latest.json");
    const value = JSON.stringify({ schemaVersion: 1, generatedAt: new Date().toISOString(), validFrom: new Date().toISOString(),
      validTo: new Date(Date.now() + 86_400_000).toISOString(), hotspots: [{ rank: 1 }] });
    return { size: value.length, text: async () => value };
  } } };
  const response = await staging.fetch(new Request(`${root}/api/inhabited-hotspots`,
    { headers: { "X-Migration-Test-Host": "www.wetbulb35.com" } }), source, {});
  assert.notEqual(response.status, 308);
});
