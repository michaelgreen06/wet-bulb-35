import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createHonoPageRenderer } from "../workers/hono-page-renderer.mjs";
import { prepareWetBulbWatchAssets } from "../scripts/prepare-wetbulbwatch-preview-assets.mjs";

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
  for (const pathname of ["/", "/wetbulb-temperature/", "/wetbulb-temperature/andorra/", "/wetbulb-temperature/andorra/encamp/vila/"]) {
    const response = await app.fetch(new Request(`${origin}${pathname}`), env);
    assert.equal(response.status, 200, pathname);
    const html = await response.text();
    assert.ok(html.includes(`<link rel="canonical" href="${origin}${pathname}">`), pathname);
    assert.ok(html.includes(`<meta property="og:url" content="${origin}${pathname}">`), pathname);
    assert.ok(html.includes(`<meta property="og:image" content="${origin}/images/wetbulb-default.jpg">`), pathname);
    const jsonLd = html.match(/<script type="application\/ld\+json">([^<]+)<\/script>/g) ?? [];
    assert.equal(jsonLd.length, 1, `single breadcrumb JSON-LD on ${pathname}`);
    const breadcrumbs = JSON.parse(jsonLd[0].slice('<script type="application/ld+json">'.length, -'</script>'.length));
    assert.equal(breadcrumbs["@type"], "BreadcrumbList", pathname);
    assert.ok(breadcrumbs.itemListElement.length > 0, pathname);
    for (const item of breadcrumbs.itemListElement) {
      assert.ok(item.item === origin || item.item.startsWith(`${origin}/`), `new-origin breadcrumb ${item.item} on ${pathname}`);
      assert.ok(!item.item.includes("wetbulb35.com"), pathname);
    }
    if (pathname.includes("/andorra/encamp/vila/")) {
      assert.equal(breadcrumbs.itemListElement.at(-1).item, `${origin}${pathname}`);
    }
    assert.ok(!html.includes("www.wetbulb35.com"), pathname);
  }
  assert.equal(providerCalls, 0);
});

test("repository onboarding separates legacy Next development from the Worker preview", () => {
  const readme = fs.readFileSync(path.join(root, "README.md"), "utf8");
  assert.match(readme, /Vercel.*retired.*Cloudflare Worker/is);
  assert.match(readme, /wetbulbwatch-migration-checklist\.md/);
  assert.match(readme, /Production deployment and domain cutover require separate approval/is);
  assert.match(readme, /## Legacy Next\.js development[\s\S]*?npm run dev/);
  assert.match(readme, /## Unbound Cloudflare Worker migration preview[\s\S]*?wrangler\.wetbulbwatch-preview\.toml/);
  assert.match(readme, /unbound Cloudflare Worker migration preview[\s\S]*?not production-equivalent/i);
});

test("migration checklist gives a local-only Worker smoke path without a deploy shortcut", () => {
  const checklist = fs.readFileSync(path.join(root, "docs/wetbulbwatch-migration-checklist.md"), "utf8");
  assert.match(checklist, /npm run build:hono-renderer-assets/);
  assert.match(checklist, /node scripts\/prepare-wetbulbwatch-preview-assets\.mjs/);
  assert.match(checklist, /wrangler dev --local --config wrangler\.wetbulbwatch-preview\.toml --ip 127\.0\.0\.1/);
  assert.match(checklist, /curl --max-time 10 --silent --show-error --include http:\/\/127\.0\.0\.1:8787\/robots\.txt/);
  assert.match(checklist, /curl --max-time 10 --silent --show-error --include http:\/\/127\.0\.0\.1:8787\/sitemap\.xml/);
  assert.match(checklist, /curl --max-time 10 --silent --show-error --include http:\/\/127\.0\.0\.1:8787\/sitemaps\/sitemap-main\.xml/);
  assert.match(checklist, /curl --max-time 10 --silent --show-error --include http:\/\/127\.0\.0\.1:8787\/wetbulb-temperature\/andorra\/encamp\/vila\//);
  assert.match(checklist, /curl --max-time 10 --silent --show-error --include http:\/\/127\.0\.0\.1:8787\/wetbulb-temperature\/andorra\/encamp\/vila\?unit=c/);
  assert.match(checklist, /sitemap index.*member.*new-host loc.*city.*new-host canonical/is);
  assert.match(checklist, /curl --max-time 10 --silent --show-error --include --header 'Accept: text\/html' http:\/\/127\.0\.0\.1:8787\/missing-page/);
  assert.match(checklist, /308.*loopback Location.*\/wetbulb-temperature\/andorra\/encamp\/vila\/\?unit=c/is);
  assert.match(checklist, /404.*HTML/is);
  assert.match(checklist, /curl --max-time 10 --silent --show-error --include http:\/\/127\.0\.0\.1:8787\/api\/inhabited-hotspots/);
  assert.match(checklist, /curl --max-time 10 --silent --show-error --include 'http:\/\/127\.0\.0\.1:8787\/api\/forecast\?path=/);
  assert.match(checklist, /curl --max-time 10 --silent --show-error --include 'http:\/\/127\.0\.0\.1:8787\/api\/weather\?lat=/);
  assert.match(checklist, /API probes.*404.*weather.*non-success.*no provider/is);
  assert.match(checklist, /Do not use wrangler deploy or --remote for this preview/i);
});

test("migration gates browser Places key restrictions for the new hostname", () => {
  const build = fs.readFileSync(path.join(root, "scripts/build-hono-renderer-assets.mjs"), "utf8");
  const renderer = fs.readFileSync(path.join(root, "lib/page-renderer.mjs"), "utf8");
  const checklist = fs.readFileSync(path.join(root, "docs/wetbulbwatch-migration-checklist.md"), "utf8");
  assert.match(build, /placesApiKey: process\.env\.NEXT_PUBLIC_GOOGLE_PLACES_API_KEY/);
  assert.match(renderer, /maps\.googleapis\.com\/maps\/api\/js\?key=/);
  assert.match(checklist, /Google Places.*browser key.*HTTP referrer.*www\.wetbulbwatch\.com/is);
  assert.match(checklist, /Do not widen the key to unrestricted referrers or change the key without separate approval/);
  assert.match(checklist, /approved production-equivalent new-host test.*autocomplete selection.*static fallback/is);
});

test("unbound preview cannot serve weather, forecast or hotspot APIs", async () => {
  const app = createHonoPageRenderer();
  let providerCalls = 0;
  const env = { CANONICAL_ORIGIN: origin, ASSETS: assets, GOOGLE_ANALYTICS_ID: "", WEATHER_PROVIDER: {
    fetch() { providerCalls += 1; throw new Error("Unexpected weather request"); },
  } };
  for (const pathname of ["/api/forecast?path=%2Fwetbulb-temperature%2Funited-states%2Ftexas%2Fhouston%2F", "/api/inhabited-hotspots", "/api/global-grid-hotspots", "/wetbulb-temperature/forecast/global-hotspots/"]) {
    const response = await app.fetch(new Request(`${origin}${pathname}`, { headers: { "user-agent": "migration-preview-test" } }), env);
    assert.equal(response.status, 404, pathname);
  }
  const weather = await app.fetch(new Request(`${origin}/api/weather?lat=29.76&lon=-95.36`, { headers: { "user-agent": "migration-preview-test" } }), env);
  assert.notEqual(weather.status, 200, "preview must not claim live weather parity");
  assert.equal(providerCalls, 0);
});

test("new-host security-header parity is characterized without inheriting private admin policy", async () => {
  const app = createHonoPageRenderer();
  const env = { CANONICAL_ORIGIN: origin, GOOGLE_ANALYTICS_ID: "", ASSETS: assets };
  const html = await app.fetch(new Request(`${origin}/`), env);
  const missing = await app.fetch(new Request(`${origin}/missing`, { headers: { accept: "text/html" } }), env);
  for (const response of [html, missing]) {
    assert.equal(response.headers.get("strict-transport-security"), "max-age=63072000");
    assert.equal(response.headers.get("content-security-policy"), null);
  }
  assert.equal(html.headers.get("access-control-allow-origin"), "*");
  assert.equal(missing.headers.get("access-control-allow-origin"), null);
  const checklist = fs.readFileSync(path.join(root, "docs/wetbulbwatch-migration-checklist.md"), "utf8");
  assert.match(checklist, /## Domain security-policy parity \(offline characterization\)/);
  assert.match(checklist, /admin\.wetbulb35\.com/);
  assert.match(checklist, /Cloudflare zone-level.*new zone/s);
});

test("new-domain hosting must be proven owner-controlled before any attachment or cutover", () => {
  const checklist = fs.readFileSync(path.join(root, "docs/wetbulbwatch-migration-checklist.md"), "utf8");
  assert.match(checklist, /wetbulbwatch\.com` apex.*www\.wetbulbwatch\.com.*redirect.*rollback/i);
  assert.match(checklist, /wetbulbwatch-com\.l\.ink/);
  assert.match(checklist, /both.*HTTP 302.*third-party destination/is);
  assert.match(checklist, /Michael must confirm control of both hostnames.*authoritative registrar\/Cloudflare account/is);
  assert.match(checklist, /Before attaching a Worker.*Michael must confirm/is);
});

test("hotspot health monitor remains pinned to the old public API until a separately approved migration", () => {
  const workflow = fs.readFileSync(path.join(root, ".github/workflows/hotspot-snapshot-monitor.yml"), "utf8");
  const monitor = fs.readFileSync(path.join(root, "scripts/check-hotspot-public-status.mjs"), "utf8");
  const checklist = fs.readFileSync(path.join(root, "docs/wetbulbwatch-migration-checklist.md"), "utf8");
  assert.match(workflow, /node scripts\/check-hotspot-public-status\.mjs \\\s*\.hotspots\/monitor-inhabited\.json \.hotspots\/monitor-global-grid\.json/);
  assert.match(monitor, /origin = "https:\/\/www\.wetbulb35\.com"/);
  assert.match(checklist, /hotspot-snapshot-monitor\.yml.*old-host public API/s);
  assert.match(checklist, /new-host.*private.*aliases.*no automatic/i);
});

test("legacy staging parity gate is not mistaken for a new-host migration gate", () => {
  const gate = fs.readFileSync(path.join(root, "scripts/staging-parity-gate.mjs"), "utf8");
  const checklist = fs.readFileSync(path.join(root, "docs/wetbulbwatch-migration-checklist.md"), "utf8");
  assert.match(gate, /DEFAULT_PRODUCTION = "https:\/\/www\.wetbulb35\.com"/);
  assert.match(gate, /assert\.match\(robotText, .*wetbulb35/);
  assert.match(gate, /sitemapMembers = .*wetbulb35/);
  assert.match(checklist, /staging-parity-gate\.mjs.*--production.*old-host.*new-host/s);
  assert.match(checklist, /new-host.*robots.*sitemap.*provider.*budget/s);
});

test("prepared new-origin assets serve robots and sitemap members without old-host links", async () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-render-"));
  try {
    const sourceDir = path.join(temp, "source");
    const outputDir = path.join(temp, "preview");
    const old = "https://www.wetbulb35.com";
    const sitemapPath = "/sitemaps/sitemap-main.xml";
    const files = new Map([
      ["/robots.txt", `User-agent: *\nDisallow: /api/sitemap-index.xml\nSitemap: ${old}/sitemap.xml\n`],
      ["/sitemap.xml", `<sitemapindex><sitemap><loc>${old}${sitemapPath}</loc><lastmod>2026-09-13</lastmod></sitemap></sitemapindex>`],
      [sitemapPath, `<urlset><url><loc>${old}/wetbulb-temperature/</loc><lastmod>2026-09-13</lastmod></url></urlset>`],
    ]);
    for (const [pathname, body] of files) {
      const target = path.join(sourceDir, pathname);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, body);
    }
    prepareWetBulbWatchAssets({ sourceDir, outputDir });
    const app = createHonoPageRenderer();
    const env = { CANONICAL_ORIGIN: origin, GOOGLE_ANALYTICS_ID: "", ASSETS: {
      async fetch(request) {
        const pathname = new URL(request.url).pathname;
        if (!files.has(pathname)) return assets.fetch(request);
        return new Response(fs.readFileSync(path.join(outputDir, pathname)), {
          headers: { "content-type": pathname.endsWith(".xml") ? "application/xml" : "text/plain" },
        });
      },
    } };
    for (const [pathname, oldBody] of files) {
      const response = await app.fetch(new Request(`${origin}${pathname}`), env);
      assert.equal(response.status, 200, pathname);
      const body = await response.text();
      assert.equal(body, oldBody.replaceAll(old, origin), pathname);
      assert.ok(!body.includes(old), pathname);
    }
    const sitemap = await (await app.fetch(new Request(`${origin}/sitemap.xml`), env)).text();
    const member = await (await app.fetch(new Request(`${origin}${sitemapPath}`), env)).text();
    assert.ok(sitemap.includes(`<loc>${origin}${sitemapPath}</loc>`));
    assert.ok(member.includes(`<loc>${origin}/wetbulb-temperature/</loc>`));
    const city = "/wetbulb-temperature/andorra/encamp/vila";
    const slashless = await app.fetch(new Request(`${origin}${city}?unit=c`), env);
    assert.equal(slashless.status, 308);
    assert.equal(slashless.headers.get("location"), `${origin}${city}/?unit=c`);
    const notFound = await app.fetch(new Request(`${origin}/missing-page`, { headers: { accept: "text/html" } }), env);
    assert.equal(notFound.status, 404);
    assert.equal(notFound.headers.get("content-type"), "text/html; charset=UTF-8");
    assert.ok(!(await notFound.text()).includes("wetbulb35.com"));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
