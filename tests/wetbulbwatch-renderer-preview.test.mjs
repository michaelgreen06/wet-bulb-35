import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createHonoPageRenderer } from "../workers/hono-page-renderer.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const origin = "https://www.wetbulbwatch.com";
const fixtureAssets = path.join(root, "tests/fixtures/hono-binding-assets");
const assets = { async fetch(request) {
  const pathname = new URL(request.url).pathname;
  const target = path.join(fixtureAssets, pathname);
  return target.startsWith(`${fixtureAssets}${path.sep}`) && fs.existsSync(target)
    ? new Response(fs.readFileSync(target)) : new Response("missing", { status: 404 });
} };

test("migration preview stays unbound and uses only the new canonical origin", () => {
  const config = fs.readFileSync(path.join(root, "wrangler.wetbulbwatch-preview.toml"), "utf8");
  assert.match(config, /^main = "workers\/hono-page-renderer\.mjs"$/m);
  assert.match(config, /^CANONICAL_ORIGIN = "https:\/\/www\.wetbulbwatch\.com"$/m);
  assert.match(config, /^workers_dev = false$/m);
  assert.match(config, /^preview_urls = false$/m);
  assert.doesNotMatch(config, /^(?:routes|route|zone_id|WEATHER_TURNSTILE_MODE|OPEN_METEO_API_MODE|HOTSPOT_FEATURE_MODE)\s*=/m);
  assert.doesNotMatch(config, /\[\[r2_buckets\]\]|\[durable_objects\]/);
});

test("new-origin preview renders representative canonical and social metadata without provider calls", async () => {
  let providerCalls = 0;
  const app = createHonoPageRenderer();
  const env = { ASSETS: assets, CANONICAL_ORIGIN: origin, GOOGLE_ANALYTICS_ID: "", WEATHER_PROVIDER: {
    fetch() { providerCalls += 1; throw new Error("Unexpected weather request"); },
  } };
  for (const pathname of ["/", "/wetbulb-temperature/", "/wetbulb-temperature/andorra/encamp/vila/"]) {
    const response = await app.fetch(new Request(`${origin}${pathname}`), env);
    assert.equal(response.status, 200, pathname);
    const html = await response.text();
    assert.ok(html.includes(`<link rel="canonical" href="${origin}${pathname}">`), pathname);
    assert.ok(html.includes(`<meta property="og:url" content="${origin}${pathname}">`), pathname);
    assert.ok(html.includes(`<meta property="og:image" content="${origin}/images/wetbulb-default.jpg">`), pathname);
    assert.ok(!html.includes("www.wetbulb35.com"), pathname);
  }
  assert.equal(providerCalls, 0);
});
