import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const root = path.resolve(import.meta.dirname, "..");
const read = (name) => fs.readFileSync(path.join(root, name), "utf8");
function field(source, name) {
  const line = source.split("\n").find((row) => row.startsWith(`${name} = `));
  return line?.slice(name.length + 3) ?? null;
}

test("cutover reuses the existing Worker, namespace, R2, limits and secrets", () => {
  const original = read("wrangler.weather-production-domain.toml");
  const migration = read("wrangler.weather-wetbulbwatch-cutover.toml");
  assert.equal(field(migration, "name"), field(original, "name"));
  assert.equal(field(migration, "main"), '"workers/wetbulbwatch-migration-edge.mjs"');
  for (const fieldName of ["compatibility_date", "workers_dev", "preview_urls", "HOTSPOT_FEATURE_MODE", "GLOBAL_GRID_HOTSPOT_FEATURE_MODE", "WEATHER_DAILY_ATTEMPT_LIMIT", "FORECAST_DAILY_ATTEMPT_LIMIT", "WEATHER_FRESH_SECONDS", "WEATHER_STALE_SECONDS", "FORECAST_FRESH_SECONDS", "FORECAST_STALE_SECONDS", "OPEN_METEO_API_MODE", "WEATHER_TURNSTILE_MODE", "WEATHER_TURNSTILE_SITE_KEY", "GOOGLE_ANALYTICS_ID"]) {
    assert.equal(field(migration, fieldName), field(original, fieldName), fieldName);
  }
  assert.match(migration, /bindings = \[\{ name = "WEATHER_GATE", class_name = "WeatherGate" \}\]/);
  assert.match(migration, /bucket_name = "wetbulb35-hotspot-snapshots-prod"/);
  assert.match(migration, /directory = "worker-assets-wetbulbwatch"/);
  assert.equal(field(migration, "CANONICAL_ORIGIN"), '"https://www.wetbulbwatch.com"');
  assert.equal(field(migration, "MIGRATION_CANONICAL_ORIGIN"), '"https://www.wetbulbwatch.com"');
  assert.equal(field(migration, "MIGRATION_PHASE"), '"redirect"');
  assert.equal(field(migration, "WEATHER_TURNSTILE_HOSTNAME"), '"www.wetbulbwatch.com"');
  const routes = migration.match(/^routes = \[(.*)\]$/m)?.[1] ?? "";
  for (const host of ["www.wetbulb35.com", "wetbulb35.com", "www.wetbulbwatch.com", "wetbulbwatch.com"]) assert.ok(routes.includes(`pattern = "${host}", custom_domain = true`), host);
  assert.equal((routes.match(/custom_domain = true/g) || []).length, 4);
});

test("phase one adds only new-zone domains to the existing Worker and preserves old apex", () => {
  const original = read("wrangler.weather-production-domain.toml");
  const prepared = read("wrangler.weather-wetbulbwatch-prepare.toml");
  const indexed = read("wrangler.weather-wetbulbwatch-indexed.toml");
  const final = read("wrangler.weather-wetbulbwatch-cutover.toml");
  for (const fieldName of ["name", "main", "compatibility_date", "workers_dev", "preview_urls", "CANONICAL_ORIGIN", "MIGRATION_CANONICAL_ORIGIN",
    "WEATHER_DAILY_ATTEMPT_LIMIT", "FORECAST_DAILY_ATTEMPT_LIMIT", "WEATHER_TURNSTILE_MODE", "WEATHER_TURNSTILE_SITE_KEY", "WEATHER_TURNSTILE_HOSTNAME", "OPEN_METEO_API_MODE"]) {
    assert.equal(field(prepared, fieldName), field(final, fieldName), fieldName);
    assert.equal(field(indexed, fieldName), field(final, fieldName), `indexed ${fieldName}`);
  }
  assert.equal(field(prepared, "name"), field(original, "name"));
  assert.equal(field(prepared, "MIGRATION_PHASE"), '"prepare"');
  assert.equal(field(indexed, "MIGRATION_PHASE"), '"indexed"');
  assert.equal(field(final, "MIGRATION_PHASE"), '"redirect"');
  assert.match(prepared, /bucket_name = "wetbulb35-hotspot-snapshots-prod"/);
  assert.match(prepared, /new_sqlite_classes = \["WeatherGate"\]/);
  const preparedRoutes = prepared.match(/^routes = \[(.*)\]$/m)?.[1] ?? "";
  const indexedRoutes = indexed.match(/^routes = \[(.*)\]$/m)?.[1] ?? "";
  const finalRoutes = final.match(/^routes = \[(.*)\]$/m)?.[1] ?? "";
  for (const host of ["www.wetbulb35.com", "www.wetbulbwatch.com", "wetbulbwatch.com"]) {
    assert.ok(preparedRoutes.includes(`pattern = "${host}", custom_domain = true`), host);
    assert.ok(indexedRoutes.includes(`pattern = "${host}", custom_domain = true`), host);
    assert.ok(finalRoutes.includes(`pattern = "${host}", custom_domain = true`), host);
  }
  assert.doesNotMatch(preparedRoutes, /pattern = "wetbulb35\.com"/);
  assert.equal(indexedRoutes, preparedRoutes, "indexability never activates old apex redirects");
  assert.match(finalRoutes, /pattern = "wetbulb35\.com"/);
  assert.equal((preparedRoutes.match(/custom_domain = true/g) || []).length, 3);
  assert.equal((finalRoutes.match(/custom_domain = true/g) || []).length, 4);
});

test("staging uses its own Access-protected Worker, DO namespace, R2 and zero upstream budget", () => {
  const config = read("wrangler.wetbulbwatch-functional-staging.toml");
  assert.equal(field(config, "main"), '"workers/wetbulbwatch-migration-staging.mjs"');
  assert.equal(field(config, "workers_dev"), "true");
  assert.equal(field(config, "preview_urls"), "false");
  assert.doesNotMatch(config, /script_name = "wetbulb35-weather-production"|bucket_name = "wetbulb35-hotspot-snapshots-prod"/);
  assert.match(config, /bindings = \[\{ name = "WEATHER_GATE", class_name = "WeatherGate" \}\]/);
  assert.match(config, /new_sqlite_classes = \["WeatherGate"\]/);
  assert.match(config, /bucket_name = "wetbulbwatch-migration-staging-snapshots"/);
  assert.doesNotMatch(config, /^routes\s*=|^route\s*=|^zone_id\s*=/m);
  assert.equal(field(config, "MIGRATION_CANONICAL_ORIGIN"), '"https://www.wetbulbwatch.com"');
  assert.equal(field(config, "MIGRATION_STAGING_HOSTNAME"), '"wetbulbwatch-migration-staging.mgdevstuff.workers.dev"');
  assert.equal(field(config, "WEATHER_DAILY_ATTEMPT_LIMIT"), '"0"');
  assert.match(config, /^\[secrets\]\nrequired = \["OPENWEATHER_API_KEY", "WEATHER_TURNSTILE_SECRET_KEY"\]$/m);
  assert.doesNotMatch(config, /^OPENWEATHER_API_KEY\s*=/m);
  assert.equal(field(config, "FORECAST_DAILY_ATTEMPT_LIMIT"), '"0"');
  assert.equal(field(config, "WEATHER_TURNSTILE_MODE"), '"enforce"');
  assert.equal(field(config, "WEATHER_TURNSTILE_SITE_KEY"), '"0x4AAAAAAHNDqxL1hWfmZ17c"');
  assert.equal(field(config, "GOOGLE_ANALYTICS_ID"), '""');
});
